package app

import (
	"errors"
	"image"
	"io"
	"net/http"

	"gorm.io/gorm"
	"yingce/backend/internal/kernel"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

const (
	imagePPTExportNotGenerated           = "image_ppt_export_not_generated"
	imagePPTExportCandidateNotAdopted    = "image_ppt_export_candidate_not_adopted"
	imagePPTExportStale                  = "image_ppt_export_stale"
	imagePPTExportAspectRatioChanged     = "image_ppt_export_aspect_ratio_changed"
	imagePPTExportResourceUnreadable     = "image_ppt_export_resource_unreadable"
	imagePPTExportCandidatePendingReview = "image_ppt_export_candidate_pending_review"
	imagePPTExportGenerationInProgress   = "image_ppt_export_generation_in_progress"
	imagePPTExportGenerationFailed       = "image_ppt_export_generation_failed"
	imagePPTExportEmptyDocument          = "image_ppt_export_empty_document"
)

func (s *Service) PreflightImagePPTExport(userID, id string, req ImagePPTExportRequest) (*ImagePPTExportPreflight, error) {
	var out *ImagePPTExportPreflight
	err := s.repo.InspectImagePPT(userID, id, func(row *model.ImagePPTProject, repo *repository.Repository) error {
		var err error
		out, _, err = s.imagePPTExportPreflight(repo, row, req)
		return err
	})
	if err != nil {
		return nil, imagePPTMapError(err)
	}
	return out, nil
}

// Both preflight and manifest creation resolve this exact revision and adoption
// set under the owned project lock. No task preparation or output registration runs.
func (s *Service) imagePPTExportPreflight(repo *repository.Repository, row *model.ImagePPTProject, req ImagePPTExportRequest) (*ImagePPTExportPreflight, []ImagePPTExportPage, error) {
	if err := imagePPTRevision(row, req.ExpectedRevision); err != nil {
		return nil, nil, err
	}
	doc, err := imagePPTDoc(row)
	if err != nil {
		return nil, nil, err
	}
	available := make(map[string]bool, len(doc.Pages))
	for _, page := range doc.Pages {
		available[page.ID] = true
	}
	selected := make(map[string]bool, len(req.PageIDs))
	for _, pageID := range req.PageIDs {
		if selected[pageID] || len(req.PageIDs) > 80 {
			return nil, nil, &kernel.AppError{Status: http.StatusBadRequest, Code: http.StatusBadRequest, Reason: "image_ppt_export_invalid_selection", Message: "导出页面重复或超过数量限制"}
		}
		if !available[pageID] {
			return nil, nil, kernel.NotFound("导出页面不存在")
		}
		selected[pageID] = true
	}
	out := &ImagePPTExportPreflight{ProjectID: row.ID, Revision: row.Revision, AllowStale: req.AllowStale, CanExport: true, PageIDs: []string{}, AdoptedVersions: []ImagePPTExportAdoption{}, Issues: []ImagePPTExportIssue{}}
	for _, page := range doc.Pages {
		if len(selected) == 0 || selected[page.ID] {
			out.PageIDs = append(out.PageIDs, page.ID)
		}
	}
	if req.AdoptedVersions != nil {
		expected := make(map[string]string, len(req.AdoptedVersions))
		for _, adopted := range req.AdoptedVersions {
			if _, duplicate := expected[adopted.PageID]; duplicate || !available[adopted.PageID] || (len(selected) > 0 && !selected[adopted.PageID]) {
				return nil, nil, imagePPTError("image_ppt_export_selection_changed", "导出范围或采用版本已变化，请重新预检")
			}
			expected[adopted.PageID] = adopted.VersionID
		}
		if len(expected) != len(out.PageIDs) {
			return nil, nil, imagePPTError("image_ppt_export_selection_changed", "导出范围或采用版本已变化，请重新预检")
		}
		for _, pageID := range out.PageIDs {
			if versionID, ok := expected[pageID]; !ok || versionID != doc.States[pageID].AdoptedVersionID {
				return nil, nil, imagePPTError("image_ppt_export_selection_changed", "导出范围或采用版本已变化，请重新预检")
			}
		}
	}
	versions, err := repo.ImagePPTVersions(row.UserID, row.ID)
	if err != nil {
		return nil, nil, err
	}
	generations, err := repo.ImagePPTGenerations(row.UserID, row.ID)
	if err != nil {
		return nil, nil, err
	}
	taskIDs := []string{}
	for _, generation := range generations {
		if generation.Purpose == "image" && available[generation.PageID] && (len(selected) == 0 || selected[generation.PageID]) {
			taskIDs = append(taskIDs, generation.TaskID)
		}
	}
	tasks, err := repo.ImagePPTTasks(row.UserID, taskIDs)
	if err != nil {
		return nil, nil, err
	}
	byTask := make(map[string]model.Task, len(tasks))
	for _, task := range tasks {
		byTask[task.ID] = task
	}
	latest := map[string]model.ImagePPTGeneration{}
	active := map[string]bool{}
	for _, generation := range generations {
		if generation.Purpose != "image" {
			continue
		}
		latest[generation.PageID] = generation
		task := byTask[generation.TaskID]
		if task.Status == model.TaskStatusQueued || task.Status == model.TaskStatusRunning {
			active[generation.PageID] = true
		}
	}
	byPage := map[string][]model.ImagePPTVersion{}
	for _, version := range versions {
		byPage[version.PageID] = append(byPage[version.PageID], version)
	}
	pages := []ImagePPTExportPage{}
	// Bind storage settings reads to the same transaction, including single-connection SQLite.
	reader := &Service{repo: repo, dataDir: s.dataDir}
	readable := map[string]bool{}
	for index, page := range doc.Pages {
		if len(selected) > 0 && !selected[page.ID] {
			continue
		}
		state := doc.States[page.ID]
		issue := func(code, message string, blocking bool) {
			out.Issues = append(out.Issues, ImagePPTExportIssue{PageID: page.ID, PageNumber: index + 1, IssueCode: code, Blocking: blocking, Message: message})
			if blocking {
				out.CanExport = false
			}
		}
		var adopted *model.ImagePPTVersion
		hasCandidate := false
		for i := range byPage[page.ID] {
			version := &byPage[page.ID][i]
			if version.ID == state.AdoptedVersionID {
				adopted = version
			} else {
				hasCandidate = true
			}
		}
		identity := ImagePPTExportAdoption{PageID: page.ID, VersionID: state.AdoptedVersionID}
		if adopted != nil {
			identity.ResourceID = adopted.ResourceID
		}
		out.AdoptedVersions = append(out.AdoptedVersions, identity)
		if state.AdoptedVersionID == "" {
			if len(byPage[page.ID]) == 0 {
				issue(imagePPTExportNotGenerated, "页面尚未生成图片，请生成并明确采用后导出", true)
			} else {
				issue(imagePPTExportCandidateNotAdopted, "页面已有候选但尚未采用；旧内容候选须重新生成", true)
			}
		} else if adopted == nil {
			issue(imagePPTExportResourceUnreadable, "已采用的图片版本不存在，请重新生成并采用", true)
		} else {
			if state.AdoptedAspectRatio != "" && state.AdoptedAspectRatio != doc.AspectRatio {
				issue(imagePPTExportAspectRatioChanged, "项目画幅已更改，请按新画幅生成并采用图片", true)
			} else if adopted.InputHash != state.InputHash {
				issue(imagePPTExportStale, "已采用图片对应旧内容；仅显式允许旧图后可继续导出", !req.AllowStale)
			}
			resource, resourceErr := repo.ResourceForUser(row.UserID, adopted.ResourceID)
			if resourceErr != nil && !errors.Is(resourceErr, gorm.ErrRecordNotFound) {
				return nil, nil, resourceErr
			}
			usable := resourceErr == nil && resource.Status == model.ResourceStatusReady && resource.Kind == "image" && resource.Width > 0 && resource.Height > 0 && adopted.Width > 0 && adopted.Height > 0
			if usable {
				var checked bool
				checked, ok := readable[resource.ID]
				if !ok {
					checked = reader.imagePPTExportResourceReadable(row.UserID, resource)
					readable[resource.ID] = checked
				}
				usable = checked
			}
			if !usable {
				issue(imagePPTExportResourceUnreadable, "已采用图片资源缺失或不可读取，不能放行导出", true)
			} else {
				pages = append(pages, ImagePPTExportPage{PageID: page.ID, VersionID: adopted.ID, ResourceID: adopted.ResourceID, Title: page.Title, Notes: page.Notes, Order: len(pages), Width: adopted.Width, Height: adopted.Height, URL: resourceFileURL(adopted.ResourceID)})
			}
		}
		if state.AdoptedVersionID != "" && hasCandidate {
			issue(imagePPTExportCandidatePendingReview, "页面还有未采用候选；当前采用图不受影响，旧内容候选不能采用", false)
		}
		if active[page.ID] {
			issue(imagePPTExportGenerationInProgress, "页面仍有图片任务进行中；本次导出仅使用当前采用版本", false)
		}
		if generation, ok := latest[page.ID]; ok {
			task, exists := byTask[generation.TaskID]
			if !exists || task.Status == model.TaskStatusFailed {
				issue(imagePPTExportGenerationFailed, "最近图片任务失败；已有采用图与候选不受影响", false)
			}
		}
	}
	if len(out.PageIDs) == 0 {
		out.CanExport = false
		out.Issues = append(out.Issues, ImagePPTExportIssue{IssueCode: imagePPTExportEmptyDocument, Blocking: true, Message: "演示文稿没有可导出的页面"})
	}
	return out, pages, nil
}

// Probe only the owned stored object, with a bounded image header read. Arbitrary
// URLs, provider/model APIs, generation registration and billing are never used.
func (s *Service) imagePPTExportResourceReadable(userID string, resource *model.Resource) bool {
	stream, err := s.imagePPTExportResourceStream(userID, resource)
	if err != nil {
		return false
	}
	if stream == nil || stream.Body == nil {
		return false
	}
	if stream.StatusCode != http.StatusOK && stream.StatusCode != http.StatusPartialContent {
		_ = stream.Body.Close()
		return false
	}
	config, _, decodeErr := image.DecodeConfig(io.LimitReader(stream.Body, 1<<20))
	closeErr := stream.Body.Close()
	return decodeErr == nil && closeErr == nil && config.Width > 0 && config.Height > 0
}

func (s *Service) imagePPTExportResourceStream(userID string, resource *model.Resource) (*ResourceStream, error) {
	if resource.Provider == "local" {
		return s.openResourceRange(userID, resource, "bytes=0-1048575")
	}
	setting, err := s.ossSettingForResourceWithSystemReader(userID, resource, s.imagePPTReadOSSSetting)
	if err != nil {
		return nil, err
	}
	setting = s.storageSettingWithRuntimePolicy(setting)
	stream, err := getOriginOSSObjectRange(setting, resource.ObjectKey, "bytes=0-1048575")
	if err != nil {
		return nil, err
	}
	if stream == nil {
		return nil, errors.New("对象存储未返回资源流")
	}
	return &ResourceStream{Resource: resource, Body: stream.Body, StatusCode: stream.StatusCode}, nil
}

// Keep the shared parser/decryption while disabling its optional legacy write.
func (s *Service) imagePPTReadOSSSetting() (*model.SystemSetting, ossSettingValue, error) {
	return s.readOSSSettingWithMigration(false)
}

func imagePPTExportPreflightError(preflight *ImagePPTExportPreflight) error {
	stale := false
	for _, issue := range preflight.Issues {
		if !issue.Blocking {
			continue
		}
		if issue.IssueCode == imagePPTExportStale {
			stale = true
			continue
		}
		return imagePPTError("image_ppt_export_not_ready", "部分页面尚未采用图片或资源不可用，请先完成导出预检")
	}
	if stale {
		return imagePPTError(imagePPTExportStale, "部分已采用图片对应旧内容，请确认后再导出")
	}
	return nil
}
