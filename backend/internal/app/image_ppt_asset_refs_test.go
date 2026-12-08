package app

import (
	"fmt"
	"reflect"
	"strings"
	"testing"

	"yingce/backend/internal/model"
)

func TestImagePPTAssetLegacyHashAndFrozenTaskIdentity(t *testing.T) {
	// Exact pre-feature field order and tags, independently of the extended DTO.
	type legacyPage struct {
		ID                   string   `json:"id"`
		Title                string   `json:"title"`
		Content              string   `json:"content"`
		Notes                string   `json:"notes"`
		Description          string   `json:"description"`
		Style                string   `json:"style"`
		ReferenceResourceIDs []string `json:"referenceResourceIds"`
	}
	legacy := legacyPage{Title: "title", Content: "content", Description: "visual", Style: "page style", ReferenceResourceIDs: []string{"legacy-ref"}}
	draft := ImagePPTDraft{AspectRatio: "16:9", Style: "global", ReferenceResourceIDs: []string{"global-ref"}}
	page := ImagePPTPageDraft{ID: "page", Title: legacy.Title, Content: legacy.Content, Notes: "speaker notes", Description: legacy.Description, Style: legacy.Style, ReferenceResourceIDs: legacy.ReferenceResourceIDs}
	expected := imagePPTHash(struct {
		AspectRatio string
		Style       string
		References  []string
		Page        legacyPage
	}{draft.AspectRatio, draft.Style, draft.ReferenceResourceIDs, legacy})
	for _, refs := range [][]ImagePPTAssetRef{nil, {}} {
		page.AssetRefs = refs
		if got := imagePPTPageHash(draft, page); got != expected {
			t.Fatalf("legacy bytes changed: %s != %s", got, expected)
		}
	}
	page.AssetRefs = []ImagePPTAssetRef{{AssetID: "image-ppt-asset:one", VersionID: "v1"}}
	one := imagePPTPageHash(draft, page)
	page.AssetRefs[0].VersionID = "v2"
	if imagePPTPageHash(draft, page) == one {
		t.Fatal("version identity missing from render fingerprint")
	}
	page.AssetRefs[0].VersionID = "v1"
	if imagePPTPageHash(draft, page) != one {
		t.Fatal("switching back did not restore the original fingerprint")
	}

	s, db, project, resource := imagePPTAssetOfflineFixture(t)
	catalog, asset := imagePPTAssetCreateFixture(t, s, project.ID, resource.ID)
	ref := ImagePPTAssetRef{AssetID: asset.ID, VersionID: asset.LatestVersionID}
	row, _ := s.repo.ImagePPTProject("owner", project.ID)
	doc, _ := imagePPTDoc(row)
	doc.Pages[0].AssetRefs = []ImagePPTAssetRef{ref}
	raw := CreateTaskRequest{Type: "canvas_image", Prompt: "render the saved page", Input: map[string]any{"prompt": "render the saved page", "config": map[string]any{"channelId": "system", "model": "offline-selector", "count": 1}}}
	pinned, err := imagePPTPinTaskReferences(s.repo, "owner", doc, "page-a", "image", raw)
	if err != nil {
		t.Fatal(err)
	}
	safe, refs, err := s.imagePPTSafeTask("owner", project.ID, "image", "16:9", pinned)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(refs, []string{resource.ID}) {
		t.Fatalf("fixed refs %v", refs)
	}
	safeHash := imagePPTHash(safe)
	other := resource
	other.ID = "new-material-image"
	if err := db.Create(&other).Error; err != nil {
		t.Fatal(err)
	}
	catalog, err = s.CreateImagePPTAssetVersion("owner", project.ID, asset.ID, ImagePPTCreateAssetVersionRequest{ExpectedCatalogRevision: catalog.CatalogRevision, ResourceID: other.ID})
	if err != nil {
		t.Fatal(err)
	}
	title, note := "Never enter the prompt", "SECRET CATALOG NOTE"
	catalog, err = s.UpdateImagePPTAsset("owner", project.ID, asset.ID, ImagePPTUpdateAssetRequest{ExpectedCatalogRevision: catalog.CatalogRevision, Title: &title, Note: &note})
	if err != nil {
		t.Fatal(err)
	}
	pinnedAgain, err := imagePPTPinTaskReferences(s.repo, "owner", doc, "page-a", "image", raw)
	if err != nil {
		t.Fatal(err)
	}
	safeAgain, refs, err := s.imagePPTSafeTask("owner", project.ID, "image", "16:9", pinnedAgain)
	if err != nil || imagePPTHash(safeAgain) != safeHash || refs[0] != resource.ID {
		t.Fatal("new catalog version changed frozen generation input")
	}
	if strings.Contains(imagePPTEncode(safeAgain), title) || strings.Contains(imagePPTEncode(safeAgain), note) {
		t.Fatal("catalog metadata entered model prompt")
	}
	snapshot := model.ImagePPTGeneration{SnapshotJSON: imagePPTEncode(struct {
		Document ImagePPTDraft `json:"document"`
	}{doc.ImagePPTDraft})}
	frozen, err := imagePPTFrozenGenerationDocument(&snapshot)
	if err != nil {
		t.Fatal(err)
	}
	doc.Pages[0].AssetRefs = []ImagePPTAssetRef{{AssetID: asset.ID, VersionID: catalog.Assets[0].LatestVersionID}}
	replay, err := imagePPTPinTaskReferences(s.repo, "owner", frozen, "page-a", "image", raw)
	if err != nil {
		t.Fatal(err)
	}
	replaySafe, _, err := s.imagePPTSafeTask("owner", project.ID, "image", "16:9", replay)
	if err != nil || imagePPTHash(replaySafe) != safeHash {
		t.Fatal("idempotent replay followed current page/latest instead of saved generation")
	}
	wrong := raw
	wrong.Input = map[string]any{"referenceImages": []any{map[string]any{"storageKey": "resource:" + other.ID}}}
	_, err = imagePPTPinTaskReferences(s.repo, "owner", frozen, "page-a", "image", wrong)
	imagePPTAssertReason(t, err, "image_ppt_asset_reference_invalid")
	legacyTaskDoc := imagePPTDocument{ImagePPTDraft: ImagePPTDraft{Pages: []ImagePPTPageDraft{{ID: "legacy"}}}}
	unchanged, err := imagePPTPinTaskReferences(s.repo, "owner", legacyTaskDoc, "legacy", "image", raw)
	if err != nil || !reflect.DeepEqual(raw, unchanged) {
		t.Fatal("legacy request bytes changed without fixed assets")
	}
}

func TestImagePPTAssetReferenceUnionLimitAndOwnerGuards(t *testing.T) {
	s, db, project, resource := imagePPTAssetOfflineFixture(t)
	catalog, asset := imagePPTAssetCreateFixture(t, s, project.ID, resource.ID)
	for _, kind := range []string{"foreign", "pending", "video", "zero-dimensions"} {
		bad := resource
		bad.ID = "bad-" + kind
		switch kind {
		case "foreign":
			bad.UserID = "stranger"
		case "pending":
			bad.Status = "processing"
		case "video":
			bad.Kind = "video"
		case "zero-dimensions":
			bad.Width = 0
		}
		if err := db.Create(&bad).Error; err != nil {
			t.Fatal(err)
		}
		before := imagePPTAssetOfflineState(t, db)
		_, err := s.CreateImagePPTAssetVersion("owner", project.ID, asset.ID, ImagePPTCreateAssetVersionRequest{ExpectedCatalogRevision: catalog.CatalogRevision, ResourceID: bad.ID})
		imagePPTAssertReason(t, err, "image_ppt_asset_resource_not_ready")
		if before != imagePPTAssetOfflineState(t, db) {
			t.Fatal("invalid resource partially changed catalog")
		}
	}
	_, err := s.CreateImagePPTAssetVersion("owner", project.ID, asset.ID, ImagePPTCreateAssetVersionRequest{ExpectedCatalogRevision: catalog.CatalogRevision, ResourceID: "missing"})
	imagePPTAssertReason(t, err, "image_ppt_asset_resource_not_ready")
	otherCatalog, err := s.CreateImagePPTAsset("owner", project.ID, ImagePPTCreateAssetRequest{ExpectedCatalogRevision: catalog.CatalogRevision, Title: "Other stable asset", ResourceID: resource.ID})
	if err != nil {
		t.Fatal(err)
	}
	otherVersion := ""
	for _, other := range otherCatalog.Assets {
		if other.ID != asset.ID {
			otherVersion = other.LatestVersionID
		}
	}
	baseDraft := imagePPTAssetDraftFromProject(project)
	for _, refs := range [][]ImagePPTAssetRef{
		{{AssetID: asset.ID, VersionID: otherVersion}},
		{{AssetID: asset.ID, VersionID: asset.LatestVersionID}, {AssetID: asset.ID, VersionID: asset.LatestVersionID}},
		{{AssetID: asset.ID, VersionID: "missing-version"}},
	} {
		next := baseDraft
		next.Pages = append([]ImagePPTPageDraft{}, baseDraft.Pages...)
		next.Pages[0].AssetRefs = refs
		before := imagePPTAssetOfflineState(t, db)
		_, err := s.SaveImagePPTProject("owner", project.ID, ImagePPTSaveRequest{ExpectedRevision: project.Revision, ImagePPTDraft: next})
		if err == nil {
			t.Fatal("invalid fixed pair accepted")
		}
		if before != imagePPTAssetOfflineState(t, db) {
			t.Fatal("invalid fixed pair partially saved")
		}
	}
	foreignProject, err := s.CreateImagePPTProject("stranger", baseDraft)
	if err != nil {
		t.Fatal(err)
	}
	foreignCatalog, err := s.ImagePPTAssetCatalog("stranger", foreignProject.ID)
	if err != nil {
		t.Fatal(err)
	}
	foreignCatalog, err = s.CreateImagePPTAsset("stranger", foreignProject.ID, ImagePPTCreateAssetRequest{ExpectedCatalogRevision: foreignCatalog.CatalogRevision, Title: "Foreign asset", ResourceID: "bad-foreign"})
	if err != nil {
		t.Fatal(err)
	}
	foreign := foreignCatalog.Assets[0]
	_, err = s.PreviewImagePPTAssetImpact("owner", project.ID, foreign.ID, ImagePPTAssetApplyRequest{ExpectedRevision: 1, VersionID: foreign.LatestVersionID, Mode: "bind", PageIDs: []string{"page-a"}})
	imagePPTAssertReason(t, err, "image_ppt_asset_not_found")
	_, err = s.ImagePPTAssetCatalog("owner", foreignProject.ID)
	if err == nil {
		t.Fatal("foreign project catalog exposed")
	}

	// Thirty-one global resources + a repeated page resource + one material = 32.
	global := []string{}
	for i := 0; i < 32; i++ {
		res := resource
		res.ID = fmt.Sprintf("union-%02d", i)
		if err := db.Create(&res).Error; err != nil {
			t.Fatal(err)
		}
		if i < 31 {
			global = append(global, res.ID)
		}
	}
	next := imagePPTAssetDraftFromProject(project)
	next.ReferenceResourceIDs = global
	next.Pages[0].ReferenceResourceIDs = []string{global[0]}
	next.Pages[0].AssetRefs = []ImagePPTAssetRef{{AssetID: asset.ID, VersionID: asset.LatestVersionID}}
	project, err = s.SaveImagePPTProject("owner", project.ID, ImagePPTSaveRequest{ExpectedRevision: project.Revision, ImagePPTDraft: next})
	if err != nil {
		t.Fatal(err)
	}
	refs, err := imagePPTPageReferenceIDs(s.repo, "owner", next, next.Pages[0], map[ImagePPTAssetRef]string{})
	if err != nil || len(refs) != 32 || refs[31] != resource.ID {
		t.Fatalf("union lost order/data %v %v", refs, err)
	}
	next = imagePPTAssetDraftFromProject(project)
	next.Pages[0].ReferenceResourceIDs = append(next.Pages[0].ReferenceResourceIDs, "union-31")
	before := imagePPTAssetOfflineState(t, db)
	_, err = s.SaveImagePPTProject("owner", project.ID, ImagePPTSaveRequest{ExpectedRevision: project.Revision, ImagePPTDraft: next})
	imagePPTAssertReason(t, err, "image_ppt_reference_limit")
	if before != imagePPTAssetOfflineState(t, db) {
		t.Fatal("33rd unique resource caused partial save")
	}
	// Raw duplicates do not consume the final resource limit. No truncation.
	next = imagePPTAssetDraftFromProject(project)
	next.ReferenceResourceIDs = nil
	next.Pages[0].ReferenceResourceIDs = nil
	for i := 0; i < 40; i++ {
		next.ReferenceResourceIDs = append(next.ReferenceResourceIDs, "union-00")
		next.Pages[0].ReferenceResourceIDs = append(next.Pages[0].ReferenceResourceIDs, "union-31")
	}
	project, err = s.SaveImagePPTProject("owner", project.ID, ImagePPTSaveRequest{ExpectedRevision: project.Revision, ImagePPTDraft: next})
	if err != nil {
		t.Fatal(err)
	}
	refs, err = imagePPTPageReferenceIDs(s.repo, "owner", next, next.Pages[0], map[ImagePPTAssetRef]string{})
	if err != nil || !reflect.DeepEqual(refs, []string{"union-00", "union-31", resource.ID}) {
		t.Fatalf("duplicate union %v %v", refs, err)
	}
}
