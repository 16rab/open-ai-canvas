package app

// These tests use only pure helpers and an isolated in-memory document database.
// They never prepare/submit/execute generation tasks, call a provider, or start a worker.
import (
	"encoding/json"
	"errors"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
	_ "modernc.org/sqlite"
	"yingce/backend/internal/kernel"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

func imagePPTOfflineFixture(t *testing.T) (*Service, *gorm.DB, ImagePPTDraft) {
	t.Helper()
	db, err := gorm.Open(sqlite.New(sqlite.Config{DriverName: "sqlite", DSN: "file:" + newID() + "?mode=memory&cache=shared"}), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	// All document operations must also work without borrowing a second connection.
	sqlDB.SetMaxOpenConns(1)
	if err := db.Exec("PRAGMA foreign_keys = ON").Error; err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&model.Resource{}, &model.ImagePPTProject{}, &model.ImagePPTQuote{}, &model.ImagePPTGeneration{}, &model.ImagePPTVersion{}, &model.ImagePPTResourceRef{}, &model.ImagePPTExportSnapshot{}, &model.SystemSetting{}, &model.UserOSSSetting{}, &model.StorageLocation{}, &model.Asset{}, &model.CanvasProject{}, &model.Task{}); err != nil {
		t.Fatal(err)
	}
	draft := ImagePPTDraft{Title: "Offline deck", AspectRatio: "16:9", Outline: "saved outline", Style: "minimal", ReferenceResourceIDs: []string{}, Pages: []ImagePPTPageDraft{{ID: "page-a", Title: "A", Content: "content", Notes: "notes", Description: "visual", ReferenceResourceIDs: []string{}}}}
	return &Service{repo: repository.New(db), dataDir: t.TempDir()}, db, draft
}

func TestImagePPTElementPromptTarget(t *testing.T) {
	doc := imagePPTDocument{ImagePPTDraft: ImagePPTDraft{
		Pages:         []ImagePPTPageDraft{{ID: "page", AssetNeeds: []ImagePPTAssetNeed{{Title: "产品", Prompt: "正面图"}}, AssetRefs: []ImagePPTAssetRef{{AssetID: "product", VersionID: "v1"}}}},
		ElementDrafts: []ImagePPTElementDraft{{ID: "draft", Title: "产品"}},
	}}
	if !imagePPTElementPromptTarget(doc, "page", "need:0") || !imagePPTElementPromptTarget(doc, "", "asset:product") || !imagePPTElementPromptTarget(doc, "", "draft:draft") {
		t.Fatal("expected both existing and pending elements to be valid targets")
	}
	if imagePPTElementPromptTarget(doc, "page", "need:1") || imagePPTElementPromptTarget(doc, "", "asset:foreign") || imagePPTElementPromptTarget(doc, "page", "draft:draft") {
		t.Fatal("accepted an element outside the document")
	}
	generation := model.ImagePPTGeneration{Purpose: "element_prompt", SnapshotJSON: `{"task":{"input":{"imagePPTElementKey":"need:0"}}}`}
	task := model.Task{ID: "task", Status: model.TaskStatusSucceeded, ResultJSON: `{"text":"独立产品图"}`}
	result := imagePPTGenerationView(generation, task, nil)
	if result.ElementKey != "need:0" || result.Proposal != "独立产品图" {
		t.Fatalf("unexpected element prompt result: %+v", result)
	}
}

func TestImagePPTReferenceImageCandidateIsKeptOutsideSlideVersions(t *testing.T) {
	s, db, draft := imagePPTOfflineFixture(t)
	draft.AspectRatio = "9:16"
	draft.ElementDrafts = []ImagePPTElementDraft{{ID: "mug", Title: "Mug", Description: "Blue glaze", Prompt: "Full product view"}}
	project, err := s.CreateImagePPTProject("owner", draft)
	if err != nil {
		t.Fatal(err)
	}
	const purpose = "element_image"
	aspect := imagePPTGenerationAspect(purpose, project.AspectRatio)
	raw := CreateTaskRequest{Type: "canvas_image", Prompt: "Mug", Input: map[string]any{
		"imagePPTElementKey": "draft:mug",
		"config":             map[string]any{"channelId": "system"},
		"capabilityOptions":  map[string]any{"aspectRatio": "1:1", "count": 1},
	}}
	safe, _, err := s.imagePPTSafeTask("owner", project.ID, purpose, aspect, raw)
	if err != nil || aspect != "1:1" || safe.Operation != "image_ppt_element_image" || safe.Input["imagePPTElementKey"] != "draft:mug" {
		t.Fatalf("incorrect safe reference image task: %+v, %v", safe, err)
	}
	if _, _, err := s.imagePPTSafeTask("owner", project.ID, purpose, project.AspectRatio, raw); err == nil {
		t.Fatal("accepted slide aspect in reference image request")
	}
	output := imagePPTOfflineImage(t, s, "candidate", "owner")
	task := model.Task{ID: "element-task", UserID: "owner", ProjectID: project.ID, Type: safe.Type, Operation: safe.Operation, Status: model.TaskStatusSucceeded, ResultJSON: `{"images":[{"resourceId":"candidate"}]}`}
	generation := model.ImagePPTGeneration{ID: "ref-generation", UserID: "owner", ProjectID: project.ID, TaskID: task.ID, Purpose: purpose, Revision: project.Revision, SnapshotJSON: imagePPTEncode(map[string]any{"task": safe})}
	for _, row := range []any{&output, &task, &generation} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	if target, err := s.mediaTaskProject(&task); err != nil || target != "" {
		t.Fatalf("could not route reference image materialization: %q, %v", target, err)
	}
	if err := s.registerImagePPTTaskOutput(s.repo, task, nil); err != nil {
		t.Fatal(err)
	}
	detail, err := s.ImagePPTProjectDetail("owner", project.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(detail.ElementDrafts) != 1 || detail.ElementDrafts[0] != draft.ElementDrafts[0] || len(detail.Pages[0].Versions) != 0 || detail.Pages[0].InputHash != project.Pages[0].InputHash {
		t.Fatalf("reference candidate changed the slide or its element setting: %+v", detail)
	}
	if len(detail.Generations) != 1 || detail.Generations[0].ResourceID != output.ID || detail.Generations[0].ElementKey != "draft:mug" || detail.Generations[0].Status != "succeeded" {
		t.Fatalf("reference candidate was not returned by its task: %+v", detail.Generations)
	}
	if err := s.repo.RequireNoImagePPTResourceReferences([]string{output.ID}); err == nil {
		t.Fatal("reference image candidate was not protected from deletion")
	}
}

func TestImagePPTProjectSourceDocuments(t *testing.T) {
	s, db, draft := imagePPTOfflineFixture(t)
	for _, resource := range []model.Resource{
		{ID: "brief", UserID: "owner", Kind: "file", Status: model.ResourceStatusReady, ObjectKey: "brief.pdf", Size: 100},
		{ID: "foreign-file", UserID: "other", Kind: "file", Status: model.ResourceStatusReady, ObjectKey: "foreign.docx", Size: 100},
	} {
		if err := db.Create(&resource).Error; err != nil {
			t.Fatal(err)
		}
	}
	source := ImagePPTSourceDocument{ID: "source", Title: "季度简报", FileName: "季度简报.pdf", MimeType: "application/pdf", Text: "成交 12 单", ResourceID: "brief", ExcludeFromPlanning: true, PageLocations: []ImagePPTSourceLocation{{Number: 2, Offset: 0}}}
	draft.SourceDocuments = []ImagePPTSourceDocument{source}
	project, err := s.CreateImagePPTProject("owner", draft)
	if err != nil {
		t.Fatal(err)
	}
	if len(project.SourceDocuments) != 1 || !reflect.DeepEqual(project.SourceDocuments[0], source) {
		t.Fatalf("source document did not round-trip: %+v", project.SourceDocuments)
	}
	var assets int64
	if err := db.Model(&model.Asset{}).Count(&assets).Error; err != nil || assets != 0 {
		t.Fatalf("source created a library asset: count=%d err=%v", assets, err)
	}
	draft.SourceDocuments[0].ResourceID = "foreign-file"
	if _, err := s.SaveImagePPTProject("owner", project.ID, ImagePPTSaveRequest{ImagePPTDraft: draft, ExpectedRevision: project.Revision}); err == nil {
		t.Fatal("accepted another account's file")
	}
	duplicate, err := s.DuplicateImagePPTProject("owner", project.ID, project.Revision)
	if err != nil {
		t.Fatal(err)
	}
	if len(duplicate.SourceDocuments) != 1 || !reflect.DeepEqual(duplicate.SourceDocuments[0], source) {
		t.Fatalf("duplicate lost source document: %+v", duplicate.SourceDocuments)
	}
	draft.SourceDocuments = nil
	saved, err := s.SaveImagePPTProject("owner", project.ID, ImagePPTSaveRequest{ImagePPTDraft: draft, ExpectedRevision: project.Revision})
	if err != nil || len(saved.SourceDocuments) != 0 {
		t.Fatalf("could not remove source document: %+v, %v", saved, err)
	}
	refs, err := s.repo.ImagePPTResourceReferences("owner", []string{source.ResourceID})
	if err != nil || len(refs) != 1 {
		t.Fatalf("expected the duplicate to retain the original file: %+v, %v", refs, err)
	}
	if err := s.DeleteImagePPTProject("owner", duplicate.ID, duplicate.Revision); err != nil {
		t.Fatal(err)
	}
	refs, err = s.repo.ImagePPTResourceReferences("owner", []string{source.ResourceID})
	if err != nil || len(refs) != 0 {
		t.Fatalf("deleted project still retains original: %+v, %v", refs, err)
	}
}

func TestImagePPTBatchAdoptionIsAtomic(t *testing.T) {
	s, db, draft := imagePPTOfflineFixture(t)
	draft.Pages = append(draft.Pages, ImagePPTPageDraft{ID: "page-b", Title: "B"})
	project, err := s.CreateImagePPTProject("owner", draft)
	if err != nil {
		t.Fatal(err)
	}
	image := imagePPTOfflineImage(t, s, "batch-image", "owner")
	if err := db.Create(&image).Error; err != nil {
		t.Fatal(err)
	}
	first := imagePPTOfflineVersion(t, s, db, project, "page-a", "one", image.ID, false, false)
	second := imagePPTOfflineVersion(t, s, db, project, "page-b", "two", image.ID, false, false)
	req := ImagePPTBatchAdoptRequest{ExpectedRevision: project.Revision, Selections: []ImagePPTAdoptSelection{
		{PageID: first.PageID, VersionID: first.ID},
		{PageID: second.PageID, VersionID: first.ID},
	}}
	if _, err := s.AdoptImagePPTVersions("owner", project.ID, req); err == nil {
		t.Fatal("adopted a candidate from another page")
	}
	unmodified, err := s.ImagePPTProjectDetail("owner", project.ID)
	if err != nil || unmodified.Revision != project.Revision || unmodified.Pages[0].AdoptedVersionID != "" {
		t.Fatalf("batch saved only its first page: %+v, %v", unmodified, err)
	}
	req.Selections[1].VersionID = second.ID
	adopted, err := s.AdoptImagePPTVersions("owner", project.ID, req)
	if err != nil || adopted.Revision != project.Revision+1 || adopted.Pages[0].AdoptedVersionID != first.ID || adopted.Pages[1].AdoptedVersionID != second.ID {
		t.Fatalf("batch did not adopt both pages in one revision: %+v, %v", adopted, err)
	}
}

func TestImagePPTAspectRatioChangeBlocksOldAdoptionUntilRatioRestored(t *testing.T) {
	s, db, draft := imagePPTOfflineFixture(t)
	project, err := s.CreateImagePPTProject("owner", draft)
	if err != nil {
		t.Fatal(err)
	}
	image := imagePPTOfflineImage(t, s, "wide-image", "owner")
	if err := db.Create(&image).Error; err != nil {
		t.Fatal(err)
	}
	imagePPTOfflineVersion(t, s, db, project, "page-a", "old-wide", image.ID, true, false)
	draft.AspectRatio = "9:16"
	portrait, err := s.SaveImagePPTProject("owner", project.ID, ImagePPTSaveRequest{ImagePPTDraft: draft, ExpectedRevision: project.Revision})
	if err != nil || portrait.Pages[0].AdoptedVersionID != "old-wide" || !portrait.Pages[0].Stale {
		t.Fatalf("changing the frame did not retain and mark the previous version stale: %+v, %v", portrait, err)
	}
	report, err := s.PreflightImagePPTExport("owner", portrait.ID, ImagePPTExportRequest{ExpectedRevision: portrait.Revision, AllowStale: true})
	if err != nil || report.CanExport {
		t.Fatalf("old frame unexpectedly eligible for export: %+v, %v", report, err)
	}
	imagePPTFindIssue(t, report, "page-a", imagePPTExportAspectRatioChanged, true)
	duplicate, err := s.DuplicateImagePPTProject("owner", portrait.ID, portrait.Revision)
	if err != nil {
		t.Fatal(err)
	}
	report, err = s.PreflightImagePPTExport("owner", duplicate.ID, ImagePPTExportRequest{ExpectedRevision: duplicate.Revision, AllowStale: true})
	if err != nil || report.CanExport {
		t.Fatalf("copied project lost its adopted frame: %+v, %v", report, err)
	}
	draft.AspectRatio = "16:9"
	wide, err := s.SaveImagePPTProject("owner", portrait.ID, ImagePPTSaveRequest{ImagePPTDraft: draft, ExpectedRevision: portrait.Revision})
	if err != nil {
		t.Fatal(err)
	}
	manifest, err := s.CreateImagePPTExportManifest("owner", wide.ID, ImagePPTExportRequest{ExpectedRevision: wide.Revision})
	if err != nil || manifest.AspectRatio != "16:9" {
		t.Fatalf("original adoption was not eligible after returning to its original frame: %+v, %v", manifest, err)
	}
}

func imagePPTOfflineImage(t *testing.T, s *Service, id, userID string) model.Resource {
	t.Helper()
	resource := model.Resource{ID: id, UserID: userID, Kind: "image", Status: "ready", Provider: "local", ObjectKey: id + ".png", MimeType: "image/png", Width: 1600, Height: 900}
	path := s.resourceObjectPath(resource.ObjectKey)
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	file, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := errors.Join(png.Encode(file, image.NewRGBA(image.Rect(0, 0, resource.Width, resource.Height))), file.Close()); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	resource.Size = info.Size()
	return resource
}

func imagePPTAssertReason(t *testing.T, err error, reason string) {
	t.Helper()
	var appErr *kernel.AppError
	if !errors.As(err, &appErr) || string(appErr.Reason) != reason {
		t.Fatalf("expected %s, got %v", reason, err)
	}
}

func TestImagePPTCreditPoolErrorUsesCapabilityMessage(t *testing.T) {
	poolErr := &repository.InsufficientPoolCreditsError{Capability: model.RedeemCapabilityImage, VideoAvailable: 1000}
	// Exercise only error translation; no credit reservation or task chain is run.
	err := imagePPTMapError(errors.Join(errors.New("reservation refused"), poolErr))
	var appErr *kernel.AppError
	if !errors.As(err, &appErr) || appErr.Message != poolErr.Error() {
		t.Fatalf("capability pool failure lost: %v", err)
	}
}

func TestImagePPTAssetNeedsPersistWithoutStalingImage(t *testing.T) {
	s, _, draft := imagePPTOfflineFixture(t)
	project, err := s.CreateImagePPTProject("owner", draft)
	if err != nil {
		t.Fatal(err)
	}
	draft.Pages[0].AssetNeeds = []ImagePPTAssetNeed{{Title: "封面素材", Prompt: "俯拍桌面"}}
	saved, err := s.SaveImagePPTProject("owner", project.ID, ImagePPTSaveRequest{ImagePPTDraft: draft, ExpectedRevision: project.Revision})
	if err != nil {
		t.Fatal(err)
	}
	if len(saved.Pages[0].AssetNeeds) != 1 || saved.Pages[0].AssetNeeds[0].Prompt != "俯拍桌面" || saved.Pages[0].InputHash != project.Pages[0].InputHash {
		t.Fatalf("unexpected persisted page: %#v", saved.Pages[0])
	}
	if _, err := imagePPTInputHash(imagePPTDocument{ImagePPTDraft: draft}, "", "assets"); err != nil {
		t.Fatal(err)
	}
	draft.ProjectAssets = []ImagePPTAssetRef{{AssetID: "missing", VersionID: "missing"}}
	if _, err := s.SaveImagePPTProject("owner", project.ID, ImagePPTSaveRequest{ImagePPTDraft: draft, ExpectedRevision: saved.Revision}); err == nil {
		t.Fatal("missing project asset was accepted")
	}
}

func TestImagePPTPageHashAndCandidateState(t *testing.T) {
	draft := ImagePPTDraft{AspectRatio: "16:9", Style: "global", ReferenceResourceIDs: []string{"ref-a"}}
	page := ImagePPTPageDraft{ID: "page", Content: "current", Notes: "speaker only", ReferenceResourceIDs: []string{"ref-b"}}
	hash := imagePPTPageHash(draft, page)
	page.ID = "remapped-copy-id"
	draft.Title = "renamed metadata"
	page.Notes = "edited speaker notes"
	page.StoryLink = "handoff to the next slide"
	if imagePPTPageHash(draft, page) != hash {
		t.Fatal("speaker notes or storyline incorrectly stale the image")
	}
	page.Conclusion = "new takeaway"
	if imagePPTPageHash(draft, page) == hash {
		t.Fatal("the takeaway must change the image fingerprint")
	}
	page.Conclusion = ""
	page.Content = "edited content"
	if imagePPTPageHash(draft, page) == hash {
		t.Fatal("content failed to stale image")
	}
	version := model.ImagePPTVersion{ID: "v1", InputHash: hash}
	if v := imagePPTVersionView(version, imagePPTPageState{InputHash: hash}); v.Adopted || v.Stale {
		t.Fatalf("first candidate was adopted: %+v", v)
	}
	if v := imagePPTVersionView(version, imagePPTPageState{InputHash: "new-hash", AdoptedVersionID: version.ID}); !v.Adopted || !v.Stale {
		t.Fatalf("adopted image not preserved stale: %+v", v)
	}
}

func TestImagePPTSafeTaskDropsSecretsAndRejectsCustomQuotes(t *testing.T) {
	s := &Service{}
	raw := CreateTaskRequest{ProjectID: "project", Type: "canvas_image", Prompt: "render", Input: map[string]any{"prompt": "render", "config": map[string]any{"channelId": "system", "model": "model", "apiKey": "SECRET", "baseUrl": "https://secret.invalid", "headers": map[string]any{"Authorization": "SECRET"}, "count": 1, "imageResolution": "2K", "imageParameters": map[string]any{"aspectRatio": "16:9", "resolution": "2K"}}, "capabilityOptions": map[string]any{"aspectRatio": "16:9", "count": 1}, "metadata": map[string]any{"secret": "SECRET"}}}
	safe, refs, err := s.imagePPTSafeTask("user", "project", "image", "16:9", raw)
	if err != nil {
		t.Fatal(err)
	}
	encoded := imagePPTEncode(safe)
	if strings.Contains(encoded, "SECRET") || strings.Contains(encoded, "secret.invalid") || len(refs) != 0 {
		t.Fatalf("unsafe snapshot: %s", encoded)
	}
	if !strings.Contains(encoded, "imageParameters") || !strings.Contains(encoded, "imageResolution") || !strings.Contains(encoded, "capabilityOptions") {
		t.Fatalf("image settings lost: %s", encoded)
	}
	changed := safe
	changed.Prompt = "different"
	if imagePPTHash(changed) == imagePPTHash(safe) {
		t.Fatal("request hash ignores task parameters")
	}
	raw.Input["capabilityOptions"] = map[string]any{"count": 2}
	if _, _, err := s.imagePPTSafeTask("user", "project", "image", "16:9", raw); err == nil {
		t.Fatal("nested multi-image count accepted")
	}
	raw.Input = map[string]any{"config": map[string]any{"apiKey": "SECRET"}}
	if _, _, err := s.imagePPTSafeTask("user", "project", "image", "16:9", raw); err == nil {
		t.Fatal("custom quote presented as free")
	}
	raw.ProjectID = "foreign"
	if _, _, err := s.imagePPTSafeTask("user", "project", "image", "16:9", raw); err == nil {
		t.Fatal("foreign project accepted")
	}
}

func TestImagePPTResolvedImageSizeRejectsSquareAndUndeclaredDefaults(t *testing.T) {
	for _, size := range []string{"", "auto", "1:1", "1024x1024", "1536x1024"} {
		if err := imagePPTResolvedImageSize(providerConfig{Size: size}, nil, "16:9"); err == nil {
			t.Fatalf("accepted non-16:9 size %q", size)
		}
	}
	for _, size := range []string{"16:9", "1600x900", "1920x1080"} {
		if err := imagePPTResolvedImageSize(providerConfig{Size: size}, nil, "16:9"); err != nil {
			t.Fatalf("rejected exact ratio %q: %v", size, err)
		}
	}
	profile := &ImageCapabilityConfig{Size: ImageSizeConfig{Presets: []ImageSizePreset{{Ratio: "16:9", Size: "1536x1024"}}}}
	if err := imagePPTResolvedImageSize(providerConfig{Size: "1536x1024"}, profile, "16:9"); err != nil {
		t.Fatalf("declared route preset not recognized: %v", err)
	}
	for ratio, pixels := range map[string]string{"4:3": "1600x1200", "9:16": "1080x1920"} {
		if err := imagePPTResolvedImageSize(providerConfig{Size: pixels}, nil, ratio); err != nil {
			t.Fatalf("rejected exact %s dimensions %q: %v", ratio, pixels, err)
		}
		if err := imagePPTResolvedImageSize(providerConfig{Size: "1920x1080"}, nil, ratio); err == nil {
			t.Fatalf("accepted a different frame for %s", ratio)
		}
	}
}

func TestImagePPTSaveAdoptAndExportAreExplicitAndRevisioned(t *testing.T) {
	s, db, draft := imagePPTOfflineFixture(t)
	project, err := s.CreateImagePPTProject("owner", draft)
	if err != nil {
		t.Fatal(err)
	}
	resource := imagePPTOfflineImage(t, s, "image", "owner")
	if err := db.Create(&resource).Error; err != nil {
		t.Fatal(err)
	}
	v := model.ImagePPTVersion{ID: "version", UserID: "owner", ProjectID: project.ID, PageID: "page-a", GenerationID: "manual-fixture", TaskID: "manual-fixture", ResourceID: resource.ID, InputHash: project.Pages[0].InputHash, Width: 1600, Height: 900, CreatedAt: time.Now()}
	if err := db.Create(&v).Error; err != nil {
		t.Fatal(err)
	}
	detail, err := s.ImagePPTProjectDetail("owner", project.ID)
	if err != nil {
		t.Fatal(err)
	}
	if detail.Revision != 1 || detail.Pages[0].AdoptedVersionID != "" || detail.Pages[0].Versions[0].Adopted {
		t.Fatal("detail adopted candidate or changed revision")
	}
	_, err = s.CreateImagePPTExportManifest("owner", project.ID, ImagePPTExportRequest{ExpectedRevision: 1})
	imagePPTAssertReason(t, err, "image_ppt_export_not_ready")
	if _, err := s.ImagePPTProjectDetail("foreign", project.ID); err == nil {
		t.Fatal("project ownership bypassed")
	}
	detail, err = s.AdoptImagePPTVersion("owner", project.ID, "page-a", ImagePPTAdoptRequest{ExpectedRevision: 1, VersionID: v.ID})
	if err != nil {
		t.Fatal(err)
	}
	if detail.Revision != 2 || !detail.Pages[0].Versions[0].Adopted {
		t.Fatalf("explicit adopt not persisted: %+v", detail)
	}
	manifest, err := s.CreateImagePPTExportManifest("owner", project.ID, ImagePPTExportRequest{ExpectedRevision: 2})
	if err != nil {
		t.Fatal(err)
	}
	if len(manifest.Pages) != 1 || manifest.Pages[0].VersionID != v.ID || manifest.Pages[0].ResourceID != resource.ID || manifest.Pages[0].Notes != "notes" {
		t.Fatalf("invalid manifest: %+v", manifest)
	}
	draft.Pages[0].Content = "edited after adoption"
	detail, err = s.SaveImagePPTProject("owner", project.ID, ImagePPTSaveRequest{ImagePPTDraft: draft, ExpectedRevision: 2})
	if err != nil {
		t.Fatal(err)
	}
	if detail.Revision != 3 || detail.Pages[0].Revision != 2 || detail.Pages[0].AdoptedVersionID != v.ID || !detail.Pages[0].Stale {
		t.Fatal("edit lost adopted image or failed to mark stale")
	}
	_, err = s.AdoptImagePPTVersion("owner", project.ID, "page-a", ImagePPTAdoptRequest{ExpectedRevision: 3, VersionID: v.ID})
	imagePPTAssertReason(t, err, "image_ppt_candidate_outdated")
	_, err = s.CreateImagePPTExportManifest("owner", project.ID, ImagePPTExportRequest{ExpectedRevision: 3})
	imagePPTAssertReason(t, err, "image_ppt_export_stale")
	if _, err = s.CreateImagePPTExportManifest("owner", project.ID, ImagePPTExportRequest{ExpectedRevision: 3, AllowStale: true}); err != nil {
		t.Fatal(err)
	}
	_, err = s.SaveImagePPTProject("owner", project.ID, ImagePPTSaveRequest{ImagePPTDraft: draft, ExpectedRevision: 2})
	imagePPTAssertReason(t, err, "image_ppt_revision_conflict")
	var saved model.ImagePPTExportSnapshot
	if err := db.First(&saved, "id = ?", manifest.ID).Error; err != nil {
		t.Fatal(err)
	}
	var original ImagePPTExportManifest
	if err := json.Unmarshal([]byte(saved.ManifestJSON), &original); err != nil {
		t.Fatal(err)
	}
	if original.Revision != 2 || original.Pages[0].VersionID != v.ID {
		t.Fatal("export snapshot was mutated")
	}
	refs, err := s.repo.ImagePPTResourceReferences("owner", []string{resource.ID})
	if err != nil || len(refs) == 0 {
		t.Fatalf("adopt/export refs missing: %v %+v", err, refs)
	}
	if err := db.Delete(&resource).Error; err == nil {
		t.Fatal("resource FK allowed deleting adopted/export image")
	}
}

func TestImagePPTDuplicateCopiesOnlyAdoptedSnapshotsWithNewIDs(t *testing.T) {
	s, db, draft := imagePPTOfflineFixture(t)
	project, err := s.CreateImagePPTProject("owner", draft)
	if err != nil {
		t.Fatal(err)
	}
	resource := imagePPTOfflineImage(t, s, "image", "owner")
	if err := db.Create(&resource).Error; err != nil {
		t.Fatal(err)
	}
	version := model.ImagePPTVersion{ID: "source", UserID: "owner", ProjectID: project.ID, PageID: draft.Pages[0].ID, GenerationID: "fixture", ResourceID: resource.ID, InputHash: project.Pages[0].InputHash, Width: 1600, Height: 900, CreatedAt: time.Now()}
	if err := db.Create(&version).Error; err != nil {
		t.Fatal(err)
	}
	project, err = s.AdoptImagePPTVersion("owner", project.ID, draft.Pages[0].ID, ImagePPTAdoptRequest{ExpectedRevision: 1, VersionID: version.ID})
	if err != nil {
		t.Fatal(err)
	}
	candidate := version
	candidate.ID, candidate.GenerationID = "unadopted-candidate", "other-fixture"
	if err := db.Create(&candidate).Error; err != nil {
		t.Fatal(err)
	}
	copy, err := s.DuplicateImagePPTProject("owner", project.ID, 2)
	if err != nil {
		t.Fatal(err)
	}
	if copy.ID == project.ID || copy.Pages[0].ID == project.Pages[0].ID || copy.Pages[0].AdoptedVersionID == version.ID || copy.Pages[0].Stale || len(copy.Generations) != 0 || len(copy.Pages[0].Versions) != 1 {
		t.Fatalf("invalid fresh copy: %+v", copy)
	}
	copied := copy.Pages[0].Versions[0]
	if copied.ResourceID != resource.ID || copied.InputHash != version.InputHash || copied.GenerationID != "" || copied.TaskID != "" || !copied.Adopted {
		t.Fatalf("snapshot lineage incorrect: %+v", copied)
	}
	if _, err := s.DuplicateImagePPTProject("owner", copy.ID, copy.Revision); err != nil {
		t.Fatal("copy of copy failed:", err)
	}
	draft.Pages[0].Content = "changed rendered content"
	project, err = s.SaveImagePPTProject("owner", project.ID, ImagePPTSaveRequest{ImagePPTDraft: draft, ExpectedRevision: 2})
	if err != nil {
		t.Fatal(err)
	}
	staleCopy, err := s.DuplicateImagePPTProject("owner", project.ID, 3)
	if err != nil {
		t.Fatal(err)
	}
	if !staleCopy.Pages[0].Stale || len(staleCopy.Pages[0].Versions) != 1 || staleCopy.Pages[0].Versions[0].ResourceID != resource.ID {
		t.Fatalf("stale snapshot lost: %+v", staleCopy)
	}
	_, err = s.DuplicateImagePPTProject("owner", project.ID, 2)
	imagePPTAssertReason(t, err, "image_ppt_revision_conflict")
	if err := s.DeleteImagePPTProject("owner", project.ID, 3); err != nil {
		t.Fatal(err)
	}
	if err := s.repo.RequireNoImagePPTResourceReferences([]string{resource.ID}); err == nil {
		t.Fatal("copied snapshots lost resource protection when source deleted")
	}
	manifest, err := s.CreateImagePPTExportManifest("owner", copy.ID, ImagePPTExportRequest{ExpectedRevision: copy.Revision})
	if err != nil || len(manifest.Pages) != 1 || manifest.Pages[0].Order != 0 || manifest.Pages[0].ResourceID != resource.ID {
		t.Fatalf("copied export invalid: %+v %v", manifest, err)
	}
}

func TestImagePPTImageSuccessNeedsUsableCandidates(t *testing.T) {
	generation := model.ImagePPTGeneration{ID: "generation", Purpose: "image"}
	task := model.Task{ID: "task", Status: model.TaskStatusSucceeded}
	view := imagePPTGenerationView(generation, task, nil)
	if view.Status != "failed" || view.Error == "" || view.VersionIDs == nil {
		t.Fatalf("empty success looked usable: %+v", view)
	}
	view = imagePPTGenerationView(generation, task, []model.ImagePPTVersion{{ID: "version", GenerationID: generation.ID}})
	if view.Status != "succeeded" || len(view.VersionIDs) != 1 {
		t.Fatalf("candidate missing: %+v", view)
	}
	generation.Purpose = "outline"
	task.ResultJSON = `{"text":"raw proposal"}`
	if view := imagePPTGenerationView(generation, task, nil); view.Proposal != "raw proposal" || view.Status != "succeeded" {
		t.Fatalf("text proposal changed: %+v", view)
	}
}

func TestImagePPTDraftValidationAndDeterministicResultResources(t *testing.T) {
	draft := ImagePPTDraft{Title: "deck", AspectRatio: "16:9", Pages: []ImagePPTPageDraft{{ID: "same"}, {ID: "same"}}}
	if validateImagePPTDraft(&draft) == nil {
		t.Fatal("duplicate page IDs accepted")
	}
	draft.Pages = nil
	if err := validateImagePPTDraft(&draft); err != nil || draft.Pages == nil || draft.ReferenceResourceIDs == nil {
		t.Fatal("empty document not normalized")
	}
	for _, ratio := range []string{"1:1", "", "garbage"} {
		draft.AspectRatio = ratio
		if validateImagePPTDraft(&draft) == nil {
			t.Fatal("unsupported ratio accepted")
		}
	}
	draft.AspectRatio = "16:9"
	draft.Pages = make([]ImagePPTPageDraft, 81)
	if validateImagePPTDraft(&draft) == nil {
		t.Fatal("81 pages accepted")
	}
	ids := imagePPTResultResources(map[string]any{"images": []any{map[string]any{"resourceId": "a"}, map[string]any{"storageKey": "resource:b"}, map[string]any{"resourceId": "a"}}, "url": "https://untrusted.invalid/image"})
	if strings.Join(ids, ",") != "a,b" {
		t.Fatalf("resource ordering/dedup failed: %v", ids)
	}
}
