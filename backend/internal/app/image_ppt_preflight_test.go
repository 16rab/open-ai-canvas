package app

// All tasks, versions and credentials below are static isolated database fixtures.
// Object-store reads are replaced in memory. No worker, provider or network runs.
import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
	"yingce/backend/internal/storage"
)

func imagePPTOfflineVersion(t *testing.T, s *Service, db *gorm.DB, project *ImagePPTProject, pageID, versionID, resourceID string, adopt, stale bool) model.ImagePPTVersion {
	t.Helper()
	row, err := s.repo.ImagePPTProject("owner", project.ID)
	if err != nil {
		t.Fatal(err)
	}
	doc, err := imagePPTDoc(row)
	if err != nil {
		t.Fatal(err)
	}
	state := doc.States[pageID]
	hash := state.InputHash
	if stale {
		hash = "prior-rendered-input"
	}
	version := model.ImagePPTVersion{ID: versionID, UserID: "owner", ProjectID: project.ID, PageID: pageID, ResourceID: resourceID, InputHash: hash, Width: 1600, Height: 900, CreatedAt: time.Now()}
	if err := db.Create(&version).Error; err != nil {
		t.Fatal(err)
	}
	if adopt {
		state.AdoptedVersionID = version.ID
		doc.States[pageID] = state
		if err := db.Model(row).Update("document_json", imagePPTEncode(doc)).Error; err != nil {
			t.Fatal(err)
		}
	}
	return version
}

func imagePPTOfflineTask(t *testing.T, db *gorm.DB, projectID, pageID, purpose, suffix string, status model.TaskStatus, result string) model.Task {
	t.Helper()
	task := model.Task{ID: "task-" + suffix, UserID: "owner", ProjectID: projectID, Status: status, ResultJSON: result, CreatedAt: time.Now()}
	generation := model.ImagePPTGeneration{ID: "generation-" + suffix, UserID: "owner", ProjectID: projectID, PageID: pageID, Purpose: purpose, TaskID: task.ID, QuoteID: "quote-" + suffix, IdempotencyKey: "fixture-" + suffix, CreatedAt: task.CreatedAt}
	if err := db.Create(&task).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&generation).Error; err != nil {
		t.Fatal(err)
	}
	return task
}

func imagePPTOfflineState(t *testing.T, db *gorm.DB) string {
	t.Helper()
	state := map[string][]map[string]any{}
	for _, table := range []string{"image_ppt_projects", "image_ppt_quotes", "image_ppt_generations", "image_ppt_versions", "image_ppt_resource_refs", "image_ppt_export_snapshots", "resources", "tasks", "system_settings", "user_oss_settings", "storage_locations"} {
		rows := []map[string]any{}
		if err := db.Table(table).Order("1, 2").Find(&rows).Error; err != nil {
			t.Fatal(err)
		}
		state[table] = rows
	}
	data, err := json.Marshal(state)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func imagePPTFindIssue(t *testing.T, report *ImagePPTExportPreflight, pageID, code string, blocking bool) {
	t.Helper()
	for _, issue := range report.Issues {
		if issue.PageID == pageID && issue.IssueCode == code {
			if issue.Blocking != blocking {
				t.Fatalf("blocking %s/%s = %v", pageID, code, issue.Blocking)
			}
			return
		}
	}
	t.Fatalf("missing issue %s/%s", pageID, code)
}

func TestImagePPTPreflightAggregatesIssuesAndPinsExactRange(t *testing.T) {
	s, db, draft := imagePPTOfflineFixture(t)
	draft.Pages = nil
	for _, id := range []string{"blank", "candidate", "review", "stale", "corrupt", "missing", "foreign", "failed"} {
		draft.Pages = append(draft.Pages, ImagePPTPageDraft{ID: id, Title: id, Content: "saved content"})
	}
	project, err := s.CreateImagePPTProject("owner", draft)
	if err != nil {
		t.Fatal(err)
	}
	good := imagePPTOfflineImage(t, s, "good", "owner")
	corrupt := imagePPTOfflineImage(t, s, "corrupt", "owner")
	missing := imagePPTOfflineImage(t, s, "missing", "owner")
	foreign := imagePPTOfflineImage(t, s, "foreign", "other-owner")
	for _, resource := range []model.Resource{good, corrupt, missing, foreign} {
		if err := db.Create(&resource).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(s.resourceObjectPath(corrupt.ObjectKey), []byte("not an image header"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(s.resourceObjectPath(missing.ObjectKey)); err != nil {
		t.Fatal(err)
	}
	imagePPTOfflineVersion(t, s, db, project, "candidate", "unadopted-old", good.ID, false, true)
	imagePPTOfflineVersion(t, s, db, project, "review", "adopt-review", good.ID, true, false)
	imagePPTOfflineVersion(t, s, db, project, "review", "candidate-review", good.ID, false, false)
	imagePPTOfflineVersion(t, s, db, project, "stale", "adopt-stale", good.ID, true, true)
	imagePPTOfflineVersion(t, s, db, project, "corrupt", "adopt-corrupt", corrupt.ID, true, false)
	imagePPTOfflineVersion(t, s, db, project, "missing", "adopt-missing", missing.ID, true, false)
	imagePPTOfflineVersion(t, s, db, project, "foreign", "adopt-foreign", foreign.ID, true, false)
	imagePPTOfflineTask(t, db, project.ID, "review", "image", "running", model.TaskStatusRunning, "")
	imagePPTOfflineTask(t, db, project.ID, "failed", "image", "failed", model.TaskStatusFailed, "")
	before := imagePPTOfflineState(t, db)
	report, err := s.PreflightImagePPTExport("owner", project.ID, ImagePPTExportRequest{ExpectedRevision: 1})
	if err != nil {
		t.Fatal(err)
	}
	if report.CanExport || len(report.AdoptedVersions) != 8 || report.Revision != 1 {
		t.Fatal("invalid aggregate report")
	}
	imagePPTFindIssue(t, report, "blank", imagePPTExportNotGenerated, true)
	imagePPTFindIssue(t, report, "candidate", imagePPTExportCandidateNotAdopted, true)
	imagePPTFindIssue(t, report, "review", imagePPTExportCandidatePendingReview, false)
	imagePPTFindIssue(t, report, "review", imagePPTExportGenerationInProgress, false)
	imagePPTFindIssue(t, report, "stale", imagePPTExportStale, true)
	for _, pageID := range []string{"corrupt", "missing", "foreign"} {
		imagePPTFindIssue(t, report, pageID, imagePPTExportResourceUnreadable, true)
	}
	imagePPTFindIssue(t, report, "failed", imagePPTExportNotGenerated, true)
	imagePPTFindIssue(t, report, "failed", imagePPTExportGenerationFailed, false)
	previous := 0
	for _, issue := range report.Issues {
		if issue.PageNumber < previous || draft.Pages[issue.PageNumber-1].ID != issue.PageID {
			t.Fatal("issues lost original deck order")
		}
		previous = issue.PageNumber
	}
	if before != imagePPTOfflineState(t, db) {
		t.Fatal("preflight changed stored data")
	}
	allowed, err := s.PreflightImagePPTExport("owner", project.ID, ImagePPTExportRequest{ExpectedRevision: 1, AllowStale: true})
	if err != nil {
		t.Fatal(err)
	}
	if allowed.CanExport {
		t.Fatal("allowStale bypassed missing/corrupt/foreign resources")
	}
	imagePPTFindIssue(t, allowed, "stale", imagePPTExportStale, false)
	req := ImagePPTExportRequest{ExpectedRevision: 1, PageIDs: []string{"stale", "review"}, AllowStale: true}
	selected, err := s.PreflightImagePPTExport("owner", project.ID, req)
	if err != nil {
		t.Fatal(err)
	}
	if !selected.CanExport || !reflect.DeepEqual(selected.PageIDs, []string{"review", "stale"}) {
		t.Fatal("selection was not fixed in document order")
	}
	for _, issue := range selected.Issues {
		if issue.PageNumber != 3 && issue.PageNumber != 4 {
			t.Fatal("page number became selection-local")
		}
	}
	req.AdoptedVersions = selected.AdoptedVersions
	manifest, err := s.CreateImagePPTExportManifest("owner", project.ID, req)
	if err != nil || len(manifest.Pages) != 2 || manifest.Pages[0].PageID != "review" || manifest.Pages[1].VersionID != "adopt-stale" {
		t.Fatalf("pinned export failed: %v", err)
	}
	for _, versions := range [][]ImagePPTExportAdoption{{{PageID: "review", VersionID: "candidate-review"}, {PageID: "stale", VersionID: "adopt-stale"}}, {}, {{PageID: "review", VersionID: "adopt-review"}}, {{PageID: "review", VersionID: "adopt-review"}, {PageID: "review", VersionID: "adopt-review"}}} {
		req.AdoptedVersions = versions
		_, err := s.CreateImagePPTExportManifest("owner", project.ID, req)
		imagePPTAssertReason(t, err, "image_ppt_export_selection_changed")
	}
	for _, ids := range [][]string{{"review", "review"}, make([]string, 81)} {
		_, err := s.PreflightImagePPTExport("owner", project.ID, ImagePPTExportRequest{ExpectedRevision: 1, PageIDs: ids})
		imagePPTAssertReason(t, err, "image_ppt_export_invalid_selection")
	}
	if _, err := s.PreflightImagePPTExport("owner", project.ID, ImagePPTExportRequest{ExpectedRevision: 1, PageIDs: []string{"not-a-page"}}); err == nil {
		t.Fatal("unknown selection accepted")
	}
	if _, err := s.PreflightImagePPTExport("other", project.ID, ImagePPTExportRequest{ExpectedRevision: 1}); err == nil {
		t.Fatal("foreign preflight accepted")
	}
	_, err = s.PreflightImagePPTExport("owner", project.ID, ImagePPTExportRequest{ExpectedRevision: 2})
	imagePPTAssertReason(t, err, "image_ppt_revision_conflict")
}

func TestImagePPTPreflightReadOnlyLegacySettingsAndPendingSuccess(t *testing.T) {
	s, db, draft := imagePPTOfflineFixture(t)
	project, err := s.CreateImagePPTProject("owner", draft)
	if err != nil {
		t.Fatal(err)
	}
	local := imagePPTOfflineImage(t, s, "fixture-image", "owner")
	data, err := os.ReadFile(s.resourceObjectPath(local.ObjectKey))
	if err != nil {
		t.Fatal(err)
	}
	setting := ossSettingValue{Enabled: true, Provider: aliyunOSSProvider, Endpoint: "https://oss-cn-hangzhou.aliyuncs.com", Bucket: "isolated-fixture", AccessKeyID: "fixture-id", AccessKeySecret: "synthetic-not-live"}
	encoded, err := json.Marshal(setting)
	if err != nil {
		t.Fatal(err)
	}
	stored := model.SystemSetting{Key: ossSettingKey, ValueJSON: string(encoded)}
	if err := s.repo.SaveSystemSetting(&stored); err != nil {
		t.Fatal(err)
	}
	remote := local
	remote.ID, remote.Provider, remote.Endpoint, remote.Bucket = "fixture-remote", setting.Provider, setting.Endpoint, setting.Bucket
	if err := db.Create(&remote).Error; err != nil {
		t.Fatal(err)
	}
	imagePPTOfflineVersion(t, s, db, project, "page-a", "adopted", remote.ID, true, false)
	imagePPTOfflineTask(t, db, project.ID, "page-a", "image", "pending-success", model.TaskStatusSucceeded, imagePPTEncode(map[string]any{"images": []any{map[string]any{"resourceId": remote.ID}}}))
	original := getOriginOSSObjectRange
	t.Cleanup(func() { getOriginOSSObjectRange = original })
	reads := 0
	getOriginOSSObjectRange = func(actual storage.Settings, key, rng string) (*storage.ObjectStream, error) {
		reads++
		if actual.Endpoint != remote.Endpoint || actual.Bucket != remote.Bucket || key != remote.ObjectKey || rng != "bytes=0-1048575" {
			t.Fatal("probe lost owned origin/range identity")
		}
		return &storage.ObjectStream{Body: io.NopCloser(bytes.NewReader(data)), StatusCode: http.StatusPartialContent}, nil
	}
	writes := 0
	track := true
	count := func(*gorm.DB) {
		if track {
			writes++
		}
	}
	if err := db.Callback().Create().Before("gorm:create").Register("fixture:count-create", count); err != nil {
		t.Fatal(err)
	}
	if err := db.Callback().Update().Before("gorm:update").Register("fixture:count-update", count); err != nil {
		t.Fatal(err)
	}
	if err := db.Callback().Delete().Before("gorm:delete").Register("fixture:count-delete", count); err != nil {
		t.Fatal(err)
	}
	before := imagePPTOfflineState(t, db)
	report, err := s.PreflightImagePPTExport("owner", project.ID, ImagePPTExportRequest{ExpectedRevision: 1})
	if err != nil || !report.CanExport || reads != 1 {
		t.Fatalf("isolated OSS probe failed: %v", err)
	}
	if writes != 0 || before != imagePPTOfflineState(t, db) {
		t.Fatal("preflight wrote configuration, tasks, snapshots, references or versions")
	}
	if _, err := os.Stat(filepath.Join(s.dataDir, ".settings-key")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("readonly plaintext read created a settings key")
	}
	// The normal reader must retain its existing optional legacy migration.
	track = false
	if _, _, err := s.readOSSSetting(); err != nil {
		t.Fatal(err)
	}
	migrated, err := s.repo.SystemSetting(ossSettingKey)
	if err != nil || migrated.ValueJSON == string(encoded) || !strings.Contains(migrated.ValueJSON, encryptedSettingPrefix) {
		t.Fatal("ordinary legacy migration changed")
	}
	track = true
	before = imagePPTOfflineState(t, db)
	if _, err := s.PreflightImagePPTExport("owner", project.ID, ImagePPTExportRequest{ExpectedRevision: 1}); err != nil {
		t.Fatal(err)
	}
	if writes != 0 || before != imagePPTOfflineState(t, db) {
		t.Fatal("encrypted preflight changed stored data")
	}
	if err := os.Remove(filepath.Join(s.dataDir, ".settings-key")); err != nil {
		t.Fatal(err)
	}
	report, err = s.PreflightImagePPTExport("owner", project.ID, ImagePPTExportRequest{ExpectedRevision: 1, AllowStale: true})
	if err != nil || report.CanExport {
		t.Fatal("encrypted resource without key was accepted")
	}
	imagePPTFindIssue(t, report, "page-a", imagePPTExportResourceUnreadable, true)
	if _, err := os.Stat(filepath.Join(s.dataDir, ".settings-key")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("preflight recreated a missing decryption key")
	}
	if writes != 0 || before != imagePPTOfflineState(t, db) {
		t.Fatal("failed readonly probe changed stored data")
	}
}

func TestImagePPTPageDeletionGuardsRealActiveTasksAndLateSuccess(t *testing.T) {
	for _, tc := range []struct {
		name, purpose string
		status        model.TaskStatus
		busy          bool
	}{{"queued-image", "image", model.TaskStatusQueued, true}, {"running-image", "image", model.TaskStatusRunning, true}, {"succeeded-image", "image", model.TaskStatusSucceeded, false}, {"failed-image", "image", model.TaskStatusFailed, false}, {"cancelled-image", "image", model.TaskStatusCancelled, false}, {"running-description", "description", model.TaskStatusRunning, false}} {
		t.Run(tc.name, func(t *testing.T) {
			s, db, draft := imagePPTOfflineFixture(t)
			project, err := s.CreateImagePPTProject("owner", draft)
			if err != nil {
				t.Fatal(err)
			}
			resource := imagePPTOfflineImage(t, s, "late-image", "owner")
			if err := db.Create(&resource).Error; err != nil {
				t.Fatal(err)
			}
			task := imagePPTOfflineTask(t, db, project.ID, "page-a", tc.purpose, tc.name, tc.status, imagePPTEncode(map[string]any{"images": []any{map[string]any{"resourceId": resource.ID}}}))
			before := imagePPTOfflineState(t, db)
			draft.Pages = []ImagePPTPageDraft{}
			saved, err := s.SaveImagePPTProject("owner", project.ID, ImagePPTSaveRequest{ImagePPTDraft: draft, ExpectedRevision: 1})
			if tc.busy {
				imagePPTAssertReason(t, err, "image_ppt_page_busy")
				if before != imagePPTOfflineState(t, db) {
					t.Fatal("rejected deletion partially wrote")
				}
				return
			}
			if err != nil || len(saved.Pages) != 0 || saved.Revision != 2 {
				t.Fatalf("terminal/nonimage deletion rejected: %v", err)
			}
			if tc.status == model.TaskStatusSucceeded {
				if err := s.registerImagePPTTaskOutput(s.repo, task, nil); err != nil {
					t.Fatal(err)
				}
				versions, err := s.repo.ImagePPTVersions("owner", project.ID)
				if err != nil || len(versions) != 0 {
					t.Fatal("late result restored deleted page version")
				}
				var refs int64
				if err := db.Model(&model.ImagePPTResourceRef{}).Count(&refs).Error; err != nil || refs != 0 {
					t.Fatal("late result attached deleted page refs")
				}
			}
			report, err := s.PreflightImagePPTExport("owner", project.ID, ImagePPTExportRequest{ExpectedRevision: 2, AllowStale: true})
			if err != nil || report.CanExport {
				t.Fatal("empty deck was exportable")
			}
			imagePPTFindIssue(t, report, "", imagePPTExportEmptyDocument, true)
		})
	}
}

func TestImagePPTPageCopyAndReorderReuseDraftWithoutRuntimeIDs(t *testing.T) {
	s, db, draft := imagePPTOfflineFixture(t)
	draft.Pages = append(draft.Pages, ImagePPTPageDraft{ID: "page-b", Title: "B"})
	project, err := s.CreateImagePPTProject("owner", draft)
	if err != nil {
		t.Fatal(err)
	}
	resource := imagePPTOfflineImage(t, s, "source-image", "owner")
	if err := db.Create(&resource).Error; err != nil {
		t.Fatal(err)
	}
	imagePPTOfflineVersion(t, s, db, project, "page-a", "source-adoption", resource.ID, true, false)
	imagePPTOfflineVersion(t, s, db, project, "page-a", "source-candidate", resource.ID, false, false)
	imagePPTOfflineTask(t, db, project.ID, "page-a", "image", "active-source", model.TaskStatusQueued, "")
	copy := draft.Pages[0]
	copy.ID = "fresh-page-copy"
	draft.Pages = []ImagePPTPageDraft{draft.Pages[1], draft.Pages[0], copy}
	saved, err := s.SaveImagePPTProject("owner", project.ID, ImagePPTSaveRequest{ImagePPTDraft: draft, ExpectedRevision: 1})
	if err != nil {
		t.Fatal(err)
	}
	if saved.Pages[1].AdoptedVersionID != "source-adoption" || saved.Pages[1].Revision != 1 || saved.Pages[1].Stale {
		t.Fatal("reorder changed source rendered state")
	}
	copied := saved.Pages[2]
	if copied.ID != copy.ID || copied.Content != copy.Content || copied.Notes != copy.Notes || copied.AdoptedVersionID != "" || copied.Revision != 1 || len(copied.Versions) != 0 {
		t.Fatal("editable copy inherited runtime identity")
	}
	for _, generation := range saved.Generations {
		if generation.PageID == copy.ID {
			t.Fatal("copy inherited task identity")
		}
	}
	draft.Pages[1].Content = "edited while image task queued"
	if _, err := s.SaveImagePPTProject("owner", project.ID, ImagePPTSaveRequest{ImagePPTDraft: draft, ExpectedRevision: 2}); err != nil {
		t.Fatal("active task blocked a nondeleting save")
	}
}
