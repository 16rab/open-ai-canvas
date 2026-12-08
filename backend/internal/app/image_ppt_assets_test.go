package app

// Pure SQLite/local PNG fixtures only. No Service.New, task preparation, model,
// provider, worker, real object store, account setting reset, or live database.
import (
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
)

func imagePPTAssetOfflineFixture(t *testing.T) (*Service, *gorm.DB, *ImagePPTProject, model.Resource) {
	t.Helper()
	s, db, draft := imagePPTOfflineFixture(t)
	if err := db.AutoMigrate(&model.User{}, &model.AssetVersion{}, &model.AssetRepresentation{}); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"owner", "stranger"} {
		if err := db.Create(&model.User{ID: id, Username: "offline-" + id, Email: id + "@invalid.test"}).Error; err != nil {
			t.Fatal(err)
		}
	}
	draft.Pages = append(draft.Pages, ImagePPTPageDraft{ID: "page-b", Title: "B", Content: "second"}, ImagePPTPageDraft{ID: "page-c", Title: "C", Content: "third"})
	project, err := s.CreateImagePPTProject("owner", draft)
	if err != nil {
		t.Fatal(err)
	}
	resource := imagePPTOfflineImage(t, s, "material-source", "owner")
	if err := db.Create(&resource).Error; err != nil {
		t.Fatal(err)
	}
	return s, db, project, resource
}
func imagePPTAssetCreateFixture(t *testing.T, s *Service, projectID, resourceID string) (*ImagePPTAssetCatalog, ImagePPTAsset) {
	t.Helper()
	catalog, err := s.ImagePPTAssetCatalog("owner", projectID)
	if err != nil {
		t.Fatal(err)
	}
	catalog, err = s.CreateImagePPTAsset("owner", projectID, ImagePPTCreateAssetRequest{ExpectedCatalogRevision: catalog.CatalogRevision, Title: "Brand asset", Category: "logo", Kind: "image", Note: "private catalog note", ResourceID: resourceID})
	if err != nil {
		t.Fatal(err)
	}
	return catalog, catalog.Assets[len(catalog.Assets)-1]
}
func imagePPTAssetOfflineState(t *testing.T, db *gorm.DB) string {
	t.Helper()
	state := map[string]any{"base": imagePPTOfflineState(t, db)}
	for _, table := range []string{"users", "assets", "asset_versions", "asset_representations"} {
		rows := []map[string]any{}
		if err := db.Table(table).Order("id").Find(&rows).Error; err != nil {
			t.Fatal(err)
		}
		state[table] = rows
	}
	return imagePPTEncode(state)
}
func imagePPTAssetDraftFromProject(project *ImagePPTProject) ImagePPTDraft {
	draft := ImagePPTDraft{Title: project.Title, AspectRatio: project.AspectRatio, Outline: project.Outline, Style: project.Style, ReferenceResourceIDs: append([]string{}, project.ReferenceResourceIDs...), Pages: []ImagePPTPageDraft{}}
	for _, page := range project.Pages {
		draft.Pages = append(draft.Pages, page.ImagePPTPageDraft)
	}
	return draft
}

func TestImagePPTAssetLifecyclePinsVersionsAndChangesOnlySelectedPages(t *testing.T) {
	s, db, project, resource := imagePPTAssetOfflineFixture(t)
	beforeCatalog := imagePPTOfflineState(t, db)
	catalog, asset := imagePPTAssetCreateFixture(t, s, project.ID, resource.ID)
	if beforeCatalog != imagePPTOfflineState(t, db) || catalog.Revision != project.Revision || asset.Category != "logo" || asset.Kind != "image" {
		t.Fatal("catalog creation changed PPT or lost metadata")
	}
	v1 := asset.Versions[0]
	_, err := s.UpdateImagePPTAsset("owner", project.ID, asset.ID, ImagePPTUpdateAssetRequest{ExpectedCatalogRevision: "stale-etag"})
	imagePPTAssertReason(t, err, "image_ppt_asset_catalog_conflict")
	bind := ImagePPTAssetApplyRequest{ExpectedRevision: project.Revision, VersionID: v1.ID, PageIDs: []string{"page-b", "page-a"}, Mode: "bind"}
	impact, err := s.PreviewImagePPTAssetImpact("owner", project.ID, asset.ID, bind)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(impact.ChangedPageIDs, []string{"page-a", "page-b"}) || len(impact.Pages) != 3 || impact.Pages[2].Status != "unselected" {
		t.Fatalf("impact %+v", impact)
	}
	applied, err := s.ApplyImagePPTAsset("owner", project.ID, asset.ID, bind)
	if err != nil {
		t.Fatal(err)
	}
	project = applied.Project
	if project.Revision != 2 || project.Pages[0].Revision != 2 || project.Pages[1].Revision != 2 || project.Pages[2].Revision != 1 || applied.Impact.Revision != 1 {
		t.Fatalf("unexpected revision scope %+v", project)
	}
	originalPageBHash := project.Pages[1].InputHash
	imagePPTOfflineVersion(t, s, db, project, "page-a", "adopted-a", resource.ID, true, false)
	imagePPTOfflineVersion(t, s, db, project, "page-b", "adopted-b", resource.ID, true, false)
	row, _ := s.repo.ImagePPTProject("owner", project.ID)
	fixedBefore := row.DocumentJSON
	legacyBefore := imagePPTOfflineState(t, db)
	var originalVersion model.AssetVersion
	if err := db.First(&originalVersion, "id = ?", v1.ID).Error; err != nil {
		t.Fatal(err)
	}
	catalog, err = s.ImagePPTAssetCatalog("owner", project.ID)
	if err != nil {
		t.Fatal(err)
	}
	oldCAS := catalog.CatalogRevision
	// A second immutable version of the SAME bytes still has a distinct identity.
	catalog, err = s.CreateImagePPTAssetVersion("owner", project.ID, asset.ID, ImagePPTCreateAssetVersionRequest{ExpectedCatalogRevision: catalog.CatalogRevision, ResourceID: resource.ID, Note: "second immutable version"})
	if err != nil {
		t.Fatal(err)
	}
	v2 := catalog.Assets[0].Versions[1]
	if legacyBefore != imagePPTOfflineState(t, db) {
		t.Fatal("creating v2 changed existing PPT/candidate/task state")
	}
	other := resource
	other.ID = "material-latest"
	if err := db.Create(&other).Error; err != nil {
		t.Fatal(err)
	}
	// Resource insertion is fixture setup; snapshot AFTER it for the metadata assertion.
	legacyBefore = imagePPTOfflineState(t, db)
	catalog, err = s.CreateImagePPTAssetVersion("owner", project.ID, asset.ID, ImagePPTCreateAssetVersionRequest{ExpectedCatalogRevision: catalog.CatalogRevision, ResourceID: other.ID})
	if err != nil {
		t.Fatal(err)
	}
	newTitle, newNote, category := "Renamed brand", "different management-only note", "product"
	catalog, err = s.UpdateImagePPTAsset("owner", project.ID, asset.ID, ImagePPTUpdateAssetRequest{ExpectedCatalogRevision: catalog.CatalogRevision, Title: &newTitle, Note: &newNote, Category: &category})
	if err != nil {
		t.Fatal(err)
	}
	if legacyBefore != imagePPTOfflineState(t, db) {
		t.Fatal("version creation/rename changed PPT, tasks, resources, settings, or export state")
	}
	elementPrompt := "固定品牌图形轮廓，保留透明背景"
	catalog, err = s.UpdateImagePPTAsset("owner", project.ID, asset.ID, ImagePPTUpdateAssetRequest{ExpectedCatalogRevision: catalog.CatalogRevision, Prompt: &elementPrompt})
	if err != nil || catalog.Assets[0].Prompt != elementPrompt || legacyBefore != imagePPTOfflineState(t, db) {
		t.Fatalf("element prompt must update catalog metadata only: %v", err)
	}
	row, _ = s.repo.ImagePPTProject("owner", project.ID)
	if row.DocumentJSON != fixedBefore || row.Revision != 2 {
		t.Fatal("new material version implicitly changed existing page pins")
	}
	var stillOriginal model.AssetVersion
	_ = db.First(&stillOriginal, "id = ?", v1.ID).Error
	if !reflect.DeepEqual(originalVersion, stillOriginal) {
		t.Fatal("old immutable version was rewritten")
	}
	_, err = s.CreateImagePPTAssetVersion("owner", project.ID, asset.ID, ImagePPTCreateAssetVersionRequest{ExpectedCatalogRevision: oldCAS, ResourceID: resource.ID})
	imagePPTAssertReason(t, err, "image_ppt_asset_catalog_conflict")
	if len(catalog.Assets[0].Usages) != 2 || catalog.Assets[0].Usages[0].VersionID != v1.ID {
		t.Fatal("usage silently followed latest")
	}
	// A pending successful task must remain unregistered during preview AND apply.
	imagePPTOfflineTask(t, db, project.ID, "page-c", "image", "asset-read-only", model.TaskStatusSucceeded, `{"images":[{"resourceId":"material-source"}]}`)
	beforeRead := imagePPTAssetOfflineState(t, db)
	writes := 0
	for _, callback := range []struct {
		register func(string, func(*gorm.DB)) error
		name     string
	}{
		{func(name string, f func(*gorm.DB)) error {
			return db.Callback().Create().After("gorm:create").Register(name, f)
		}, "asset-read-create"},
		{func(name string, f func(*gorm.DB)) error {
			return db.Callback().Update().After("gorm:update").Register(name, f)
		}, "asset-read-update"},
		{func(name string, f func(*gorm.DB)) error {
			return db.Callback().Delete().After("gorm:delete").Register(name, f)
		}, "asset-read-delete"},
	} {
		if err := callback.register(callback.name, func(*gorm.DB) { writes++ }); err != nil {
			t.Fatal(err)
		}
	}
	switchReq := ImagePPTAssetApplyRequest{ExpectedRevision: 2, VersionID: v2.ID, PageIDs: []string{"page-c", "page-b"}, Mode: "switch"}
	impact, err = s.PreviewImagePPTAssetImpact("owner", project.ID, asset.ID, switchReq)
	if err != nil {
		t.Fatal(err)
	}
	if writes != 0 || beforeRead != imagePPTAssetOfflineState(t, db) {
		t.Fatal("impact is not read only")
	}
	if _, err := os.Stat(filepath.Join(s.dataDir, ".settings-key")); !os.IsNotExist(err) {
		t.Fatal("impact created an encryption key")
	}
	if impact.Pages[0].Status != "unselected" || impact.Pages[1].Status != "changed" || !impact.Pages[1].WillBeStale || impact.Pages[2].Status != "skipped" || impact.Pages[0].WillBeStale {
		t.Fatalf("wrong all-page impact %+v", impact)
	}
	applied, err = s.ApplyImagePPTAsset("owner", project.ID, asset.ID, switchReq)
	if err != nil {
		t.Fatal(err)
	}
	project = applied.Project
	if project.Revision != 3 || project.Pages[0].Revision != 2 || project.Pages[1].Revision != 3 || project.Pages[2].Revision != 1 || project.Pages[0].Stale || !project.Pages[1].Stale || len(project.Pages[2].Versions) != 0 {
		t.Fatalf("atomic switch scope %+v", project)
	}
	if project.Pages[1].InputHash == originalPageBHash {
		t.Fatal("fixed version identity absent from hash")
	}
	if project.Pages[0].AssetRefs[0].VersionID != v1.ID || project.Pages[1].AssetRefs[0].VersionID != v2.ID || project.Pages[1].AdoptedVersionID != "adopted-b" {
		t.Fatal("wrong pair/adoption after switch")
	}
	var candidateCount int64
	_ = db.Model(&model.ImagePPTVersion{}).Count(&candidateCount).Error
	if candidateCount != 2 {
		t.Fatal("apply registered an unrelated successful output")
	}
	beforeNoOp := imagePPTAssetOfflineState(t, db)
	switchReq.ExpectedRevision = 3
	_, err = s.ApplyImagePPTAsset("owner", project.ID, asset.ID, switchReq)
	imagePPTAssertReason(t, err, "image_ppt_asset_no_changes")
	if beforeNoOp != imagePPTAssetOfflineState(t, db) {
		t.Fatal("no-op changed persistent state")
	}
	// Export continues to use explicit adopted whole-page images, never material bytes/latest.
	report, err := s.PreflightImagePPTExport("owner", project.ID, ImagePPTExportRequest{ExpectedRevision: 3, PageIDs: []string{"page-a", "page-b"}})
	if err != nil {
		t.Fatal(err)
	}
	imagePPTFindIssue(t, report, "page-b", imagePPTExportStale, true)
	if report.CanExport {
		t.Fatal("stale adopted page exported implicitly")
	}
	report, err = s.PreflightImagePPTExport("owner", project.ID, ImagePPTExportRequest{ExpectedRevision: 3, PageIDs: []string{"page-b"}, AllowStale: true})
	if err != nil || !report.CanExport {
		t.Fatalf("explicit stale export %v %+v", err, report)
	}
	_, err = s.CreateImagePPTExportManifest("owner", project.ID, ImagePPTExportRequest{ExpectedRevision: 3, PageIDs: report.PageIDs, AllowStale: true, AdoptedVersions: report.AdoptedVersions})
	if err != nil {
		t.Fatal(err)
	}
	// Zero selected pages, duplicates, foreign pages and stale revisions never mean all.
	for _, req := range []ImagePPTAssetApplyRequest{
		{ExpectedRevision: 3, VersionID: v2.ID, Mode: "bind"},
		{ExpectedRevision: 3, VersionID: v2.ID, Mode: "bind", PageIDs: []string{"page-a", "page-a"}},
		{ExpectedRevision: 3, VersionID: v2.ID, Mode: "bind", PageIDs: []string{"foreign-page"}},
	} {
		_, err := s.PreviewImagePPTAssetImpact("owner", project.ID, asset.ID, req)
		imagePPTAssertReason(t, err, "image_ppt_asset_reference_invalid")
	}
	switchReq.ExpectedRevision = 2
	_, err = s.PreviewImagePPTAssetImpact("owner", project.ID, asset.ID, switchReq)
	imagePPTAssertReason(t, err, "image_ppt_revision_conflict")
	back := ImagePPTAssetApplyRequest{ExpectedRevision: 3, VersionID: v1.ID, Mode: "switch", PageIDs: []string{"page-b"}}
	backImpact, err := s.PreviewImagePPTAssetImpact("owner", project.ID, asset.ID, back)
	if err != nil {
		t.Fatal(err)
	}
	if backImpact.Pages[1].Status != "changed" || backImpact.Pages[1].WillBeStale {
		t.Fatal("return to the adopted input incorrectly marked stale")
	}
	restored, err := s.ApplyImagePPTAsset("owner", project.ID, asset.ID, back)
	if err != nil {
		t.Fatal(err)
	}
	if restored.Project.Revision != 4 || restored.Project.Pages[1].Stale || restored.Project.Pages[1].InputHash != originalPageBHash || restored.Project.Pages[1].AdoptedVersionID != "adopted-b" {
		t.Fatal("switch-back failed to restore adoption/hash validity")
	}
}

func TestImagePPTPlanAndReferenceUsageSurviveSaveAndVersionSwitch(t *testing.T) {
	s, _, project, resource := imagePPTAssetOfflineFixture(t)
	catalog, asset := imagePPTAssetCreateFixture(t, s, project.ID, resource.ID)
	catalog, err := s.CreateImagePPTAssetVersion("owner", project.ID, asset.ID, ImagePPTCreateAssetVersionRequest{ExpectedCatalogRevision: catalog.CatalogRevision, ResourceID: resource.ID})
	if err != nil {
		t.Fatal(err)
	}
	draft := imagePPTAssetDraftFromProject(project)
	draft.Plan = &ImagePPTPlan{Objective: "  Explain the quarter  ", CoreMessage: "Growth came from renewals"}
	draft.Pages[0].AssetRefs = []ImagePPTAssetRef{{AssetID: asset.ID, VersionID: asset.LatestVersionID, Usage: "background"}}
	draft.Pages[1].AssetRefs = []ImagePPTAssetRef{{AssetID: asset.ID, VersionID: asset.LatestVersionID}}
	before := project.Pages[2].InputHash
	project, err = s.SaveImagePPTProject("owner", project.ID, ImagePPTSaveRequest{ImagePPTDraft: draft, ExpectedRevision: project.Revision})
	if err != nil {
		t.Fatal(err)
	}
	if project.Plan == nil || project.Plan.Objective != "Explain the quarter" || project.Pages[2].InputHash == before {
		t.Fatalf("frame did not retain the confirmed presentation plan: %+v", project.Plan)
	}
	unchanged := project.Pages[1].InputHash
	updated, err := s.ApplyImagePPTAsset("owner", project.ID, asset.ID, ImagePPTAssetApplyRequest{ExpectedRevision: project.Revision, VersionID: catalog.Assets[0].LatestVersionID, PageIDs: []string{"page-a"}, Mode: "switch"})
	if err != nil {
		t.Fatal(err)
	}
	ref := updated.Project.Pages[0].AssetRefs[0]
	if ref.VersionID == asset.LatestVersionID || ref.Usage != "background" || updated.Project.Pages[1].InputHash != unchanged || updated.Project.Plan == nil || *updated.Project.Plan != *project.Plan {
		t.Fatalf("switch lost plan, reference usage, or unrelated page identity: %+v", updated.Project)
	}
	restored, err := s.ImagePPTProjectDetail("owner", project.ID)
	if err != nil || restored.Plan == nil || restored.Pages[0].AssetRefs[0] != ref {
		t.Fatalf("failed to reload plan and page usage: %+v, %v", restored, err)
	}
}

func TestImagePPTAssetCopyKeepsFixedInputsAfterSourceDeletion(t *testing.T) {
	s, db, project, resource := imagePPTAssetOfflineFixture(t)
	_, asset := imagePPTAssetCreateFixture(t, s, project.ID, resource.ID)
	applied, err := s.ApplyImagePPTAsset("owner", project.ID, asset.ID, ImagePPTAssetApplyRequest{ExpectedRevision: 1, VersionID: asset.LatestVersionID, PageIDs: []string{"page-a"}, Mode: "bind"})
	if err != nil {
		t.Fatal(err)
	}
	project = applied.Project
	imagePPTOfflineVersion(t, s, db, project, "page-a", "source-output", resource.ID, true, false)
	draft := imagePPTAssetDraftFromProject(project)
	copyPage := draft.Pages[0]
	copyPage.ID = "new-page-id"
	draft.Pages = append(draft.Pages, copyPage)
	project, err = s.SaveImagePPTProject("owner", project.ID, ImagePPTSaveRequest{ImagePPTDraft: draft, ExpectedRevision: project.Revision})
	if err != nil {
		t.Fatal(err)
	}
	page := project.Pages[len(project.Pages)-1]
	if page.ID == "page-a" || page.AdoptedVersionID != "" || len(page.Versions) != 0 || len(page.AssetRefs) != 1 || page.AssetRefs[0].VersionID != asset.LatestVersionID {
		t.Fatalf("unsafe page copy %+v", page)
	}
	duplicate, err := s.DuplicateImagePPTProject("owner", project.ID, project.Revision)
	if err != nil {
		t.Fatal(err)
	}
	if duplicate.Pages[0].ID == project.Pages[0].ID || duplicate.Pages[0].AssetRefs[0] != project.Pages[0].AssetRefs[0] || duplicate.Pages[0].Stale {
		t.Fatal("project duplicate lost immutable inputs/adopted validity")
	}
	if err := s.DeleteImagePPTProject("owner", project.ID, project.Revision); err != nil {
		t.Fatal(err)
	}
	catalog, err := s.ImagePPTAssetCatalog("owner", duplicate.ID)
	if err != nil || len(catalog.Assets) != 1 {
		t.Fatalf("catalog depended on source deck %v", err)
	}
	resourceView, err := imagePPTResolveAssetRef(s.repo, "owner", duplicate.Pages[0].AssetRefs[0])
	if err != nil || resourceView.ID != resource.ID {
		t.Fatalf("copy input was lost %v", err)
	}
	if err := s.repo.RequireNoImagePPTResourceReferences([]string{resource.ID}); err == nil {
		t.Fatal("material/copy resource lost deletion protection")
	}
	for _, page := range duplicate.Pages {
		for _, version := range page.Versions {
			if version.TaskID != "" || version.GenerationID != "" {
				t.Fatal("copied execution identity")
			}
		}
	}
	var representations []model.AssetRepresentation
	_ = db.Find(&representations).Error
	for _, rep := range representations {
		if rep.TaskID != "" {
			t.Fatal("material representation invented a generation task")
		}
	}
}
