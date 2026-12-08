package app

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode/utf16"

	"gorm.io/gorm"
	"yingce/backend/internal/kernel"
	"yingce/backend/internal/model"
	"yingce/backend/internal/platform"
	"yingce/backend/internal/repository"
)

type imagePPTPageState struct {
	Revision           int64  `json:"revision"`
	InputHash          string `json:"inputHash"`
	AdoptedVersionID   string `json:"adoptedVersionId"`
	AdoptedAspectRatio string `json:"adoptedAspectRatio,omitempty"`
}
type imagePPTDocument struct {
	ImagePPTDraft
	States map[string]imagePPTPageState `json:"pageStates"`
}

func imagePPTError(reason, message string) error {
	return &kernel.AppError{Status: 409, Code: 409, Reason: kernel.ErrorReason(reason), Message: message}
}
func imagePPTMapError(err error) error {
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return kernel.NotFound("演示文稿或引用的资源不存在")
	}
	var poolErr *repository.InsufficientPoolCreditsError
	if errors.As(err, &poolErr) {
		return BadAuthRequest(poolErr.Error())
	}
	if errors.Is(err, repository.ErrInsufficientCredits) {
		return BadAuthRequest("积分不足，请充值后重试")
	}
	if errors.Is(err, repository.ErrActiveTaskLimit) {
		return BadAuthRequest("同时排队或运行的任务已达到上限")
	}
	if errors.Is(err, repository.ErrProjectHasActiveTasks) {
		return imagePPTError("image_ppt_active_tasks", "演示文稿还有进行中的任务，请等待完成或取消后删除")
	}
	return err
}
func imagePPTHash(value any) string {
	raw, _ := json.Marshal(value)
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}
func imagePPTEncode(value any) string { raw, _ := json.Marshal(value); return string(raw) }
func imagePPTDoc(row *model.ImagePPTProject) (imagePPTDocument, error) {
	var doc imagePPTDocument
	err := json.Unmarshal([]byte(row.DocumentJSON), &doc)
	if doc.States == nil {
		doc.States = map[string]imagePPTPageState{}
	}
	return doc, err
}
func imagePPTRevision(row *model.ImagePPTProject, expected int64) error {
	if expected <= 0 || row.Revision != expected {
		return imagePPTError("image_ppt_revision_conflict", "演示文稿已更新，请刷新后重试")
	}
	return nil
}
func imagePPTPageHash(doc ImagePPTDraft, page ImagePPTPageDraft) string {
	page.ID = "" // Identity and speaker notes are metadata, not rendered input.
	page.Notes = ""
	page.StoryLink = ""
	page.AssetNeeds = nil // Planning text is separate from references that actually reach the model.
	page.Evidence = ""
	page.SourceCitations = nil
	return imagePPTHash(struct {
		AspectRatio string
		Style       string
		References  []string
		Page        ImagePPTPageDraft
		Terminology string        `json:"terminology,omitempty"`
		Plan        *ImagePPTPlan `json:"plan,omitempty"`
	}{doc.AspectRatio, doc.Style, doc.ReferenceResourceIDs, page, doc.Terminology, doc.Plan})
}
func imagePPTInputHash(doc imagePPTDocument, pageID, purpose string) (string, error) {
	if imagePPTElementPurpose(purpose) && pageID == "" {
		return imagePPTHash(doc.ImagePPTDraft), nil
	}
	if (purpose == "outline" || purpose == "assets") && pageID == "" {
		if purpose == "assets" && len(doc.Pages) == 0 {
			return "", BadAuthRequest("请先添加文稿页面")
		}
		return imagePPTHash(doc.ImagePPTDraft), nil
	}
	if purpose != "image" && purpose != imagePPTRegionPurpose && purpose != "description" && purpose != "review" && purpose != "rewrite" && purpose != "insert" && !imagePPTElementPurpose(purpose) {
		return "", BadAuthRequest("生成用途无效")
	}
	for _, page := range doc.Pages {
		if page.ID == pageID {
			if purpose == "rewrite" || purpose == "insert" || imagePPTElementPurpose(purpose) {
				if purpose == "insert" && len(doc.Pages) >= 80 {
					return "", BadAuthRequest("文稿最多 80 页")
				}
				return imagePPTHash(doc.ImagePPTDraft), nil
			}
			state := doc.States[pageID]
			if (purpose == "review" || purpose == imagePPTRegionPurpose) && state.AdoptedVersionID == "" {
				return "", BadAuthRequest("请先采用本页图片")
			}
			if purpose == imagePPTRegionPurpose {
				return imagePPTHash(struct {
					PageHash      string
					BaseVersionID string
				}{state.InputHash, state.AdoptedVersionID}), nil
			}
			return imagePPTPageHash(doc.ImagePPTDraft, page), nil
		}
	}
	return "", kernel.NotFound("页面不存在")
}
func validateImagePPTDraft(d *ImagePPTDraft) error {
	d.Title = strings.TrimSpace(d.Title)
	if d.Title == "" || len(d.Title) > 240 {
		return BadAuthRequest("标题必须为 1–240 字节")
	}
	switch d.AspectRatio {
	case "16:9", "4:3", "9:16":
	default:
		return BadAuthRequest("页面比例无效")
	}
	if d.Plan != nil {
		d.Plan.Objective = strings.TrimSpace(d.Plan.Objective)
		d.Plan.CoreMessage = strings.TrimSpace(d.Plan.CoreMessage)
		if len(d.Plan.Objective) > 1800 || len(d.Plan.CoreMessage) > 1800 {
			return BadAuthRequest("整稿目标和核心结论分别最多1800字节")
		}
		if *d.Plan == (ImagePPTPlan{}) {
			d.Plan = nil
		}
	}
	if len(d.Pages) > 80 || len(d.ReferenceResourceIDs) > 256 || len(d.SourceDocuments) > 32 || len(d.Terminology) > 6000 || len(imagePPTEncode(d)) > 2<<20 {
		return BadAuthRequest("演示文稿超过大小限制")
	}
	if d.ReferenceResourceIDs == nil {
		d.ReferenceResourceIDs = []string{}
	}
	if len(d.ElementDrafts) > 256 {
		return BadAuthRequest("参考元素最多 256 项")
	}
	elementIDs := map[string]bool{}
	for i := range d.ElementDrafts {
		element := &d.ElementDrafts[i]
		element.Title = strings.TrimSpace(element.Title)
		if element.ID == "" || len(element.ID) > 80 || elementIDs[element.ID] || element.Title == "" || len(element.Title) > 240 || len(element.Description) > 2000 || len(element.Prompt) > 6000 {
			return BadAuthRequest("参考元素设定无效或超过大小限制")
		}
		elementIDs[element.ID] = true
	}
	if d.Pages == nil {
		d.Pages = []ImagePPTPageDraft{}
	}
	seenDocuments := map[string]bool{}
	documentBytes := 0
	for i := range d.SourceDocuments {
		doc := &d.SourceDocuments[i]
		doc.ID = strings.TrimSpace(doc.ID)
		doc.Title = strings.TrimSpace(doc.Title)
		doc.FileName = strings.TrimSpace(doc.FileName)
		doc.MimeType = strings.TrimSpace(doc.MimeType)
		doc.Text = strings.TrimSpace(doc.Text)
		doc.ResourceID = strings.TrimSpace(doc.ResourceID)
		if doc.ID == "" || seenDocuments[doc.ID] || len(doc.ID) > 80 || doc.Title == "" || len(doc.Title) > 512 || doc.FileName == "" || len(doc.FileName) > 512 || doc.Text == "" || len(doc.MimeType) > 128 || doc.ResourceID == "" || len(doc.ResourceID) > 80 {
			return BadAuthRequest("项目资料记录无效")
		}
		documentBytes += len(doc.Text)
		seenDocuments[doc.ID] = true
		if len(doc.PageLocations) > 2000 {
			return BadAuthRequest("项目资料页码索引过多")
		}
		textLength := 0
		for _, character := range doc.Text {
			textLength += utf16.RuneLen(character)
		}
		lastNumber, lastOffset := 0, -1
		for _, location := range doc.PageLocations {
			if location.Number <= lastNumber || location.Offset <= lastOffset || location.Offset >= textLength {
				return BadAuthRequest("项目资料页码索引无效")
			}
			lastNumber, lastOffset = location.Number, location.Offset
		}
	}
	if documentBytes > 60000 {
		return BadAuthRequest("项目资料的解析文字合计不能超过 60 KB")
	}
	seen := map[string]bool{}
	for i := range d.Pages {
		p := &d.Pages[i]
		p.ID = strings.TrimSpace(p.ID)
		if p.ID == "" || len(p.ID) > 80 || seen[p.ID] || strings.ContainsAny(p.ID, "/\\\x00") {
			return BadAuthRequest("页面 ID 无效或重复")
		}
		seen[p.ID] = true
		if len(p.ReferenceResourceIDs) > 256 {
			return BadAuthRequest("页面参考图片过多")
		}
		if p.ReferenceResourceIDs == nil {
			p.ReferenceResourceIDs = []string{}
		}
		if err := imagePPTValidateAssetRefs(p); err != nil {
			return err
		}
		if len(p.Evidence) > 6000 {
			return BadAuthRequest("本页证据说明不能超过6000字节")
		}
		if len(p.SourceCitations) > 16 {
			return BadAuthRequest("每页最多保留 16 个资料出处")
		}
		for _, citation := range p.SourceCitations {
			if !seenDocuments[citation.DocumentID] || citation.Location <= 0 {
				return BadAuthRequest("页面资料出处无效")
			}
		}
		if len(p.AssetNeeds) > 16 {
			return BadAuthRequest("每页素材需求不能超过16项")
		}
		for _, need := range p.AssetNeeds {
			if strings.TrimSpace(need.Title) == "" || len(need.Title) > 240 || strings.TrimSpace(need.Prompt) == "" || len(need.Prompt) > 6000 {
				return BadAuthRequest("素材需求须包含不超过240字节的名称和不超过6000字节的提示词")
			}
		}
	}
	for _, id := range imagePPTDraftRefs(*d) {
		if id == "" || len(id) > 80 {
			return BadAuthRequest("资源 ID 无效")
		}
	}
	return nil
}
func imagePPTDraftRefs(d ImagePPTDraft) []string {
	ids := append([]string{}, d.ReferenceResourceIDs...)
	for _, p := range d.Pages {
		ids = append(ids, p.ReferenceResourceIDs...)
	}
	return ids
}
func (s *Service) imagePPTQuota(repo *repository.Repository, userID string, delta int64, creating bool) error {
	// Read through the transaction connection; never borrow a root connection while locked.
	policy, err := platform.New(repo, nil, nil).RuntimePolicy()
	if err != nil {
		return err
	}
	usage, err := repo.UserStructuredStorageUsage(userID)
	if err != nil {
		return err
	}
	if creating {
		rows, err := repo.ImagePPTProjects(userID)
		if err != nil {
			return err
		}
		if len(rows) >= 256 {
			return QuotaExceeded("演示文稿数量已达到 256 个上限")
		}
	}
	return validateStructuredStorageQuotaWithPolicy(usage, "canvas", false, delta, policy.Resource)
}
func (s *Service) ListImagePPTProjects(userID string) ([]ImagePPTSummary, error) {
	rows, err := s.repo.ImagePPTProjects(userID)
	if err != nil {
		return nil, err
	}
	out := []ImagePPTSummary{}
	for _, r := range rows {
		doc, err := imagePPTDoc(&r)
		if err != nil {
			return nil, err
		}
		summary := ImagePPTSummary{ID: r.ID, Title: r.Title, Revision: r.Revision, AspectRatio: doc.AspectRatio, PageCount: len(doc.Pages), CreatedAt: r.CreatedAt, UpdatedAt: r.UpdatedAt}
		if len(doc.Pages) > 0 {
			vs, err := s.repo.ImagePPTVersions(userID, r.ID)
			if err != nil {
				return nil, err
			}
			adopted := doc.States[doc.Pages[0].ID].AdoptedVersionID
			activePages := make(map[string]imagePPTPageState, len(doc.Pages))
			for _, page := range doc.Pages {
				activePages[page.ID] = doc.States[page.ID]
			}
			for _, v := range vs {
				if v.ID == adopted {
					summary.CoverResourceID = v.ResourceID
				}
				if state, ok := activePages[v.PageID]; ok && state.AdoptedVersionID == v.ID && state.InputHash == v.InputHash && v.ResourceID != "" {
					summary.CurrentAdopted++
				}
			}
		}
		out = append(out, summary)
	}
	return out, nil
}
func (s *Service) CreateImagePPTProject(userID string, draft ImagePPTDraft) (*ImagePPTProject, error) {
	if err := validateImagePPTDraft(&draft); err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	doc := imagePPTDocument{ImagePPTDraft: draft, States: map[string]imagePPTPageState{}}
	for _, p := range draft.Pages {
		doc.States[p.ID] = imagePPTPageState{Revision: 1, InputHash: imagePPTPageHash(draft, p)}
	}
	row := model.ImagePPTProject{ID: newID(), UserID: userID, Title: draft.Title, Revision: 1, DocumentJSON: imagePPTEncode(doc), CreatedAt: now, UpdatedAt: now}
	s.storageMu.Lock()
	err := s.repo.Transaction(func(repo *repository.Repository) error {
		if err := s.imagePPTQuota(repo, userID, int64(len(row.DocumentJSON)+512), true); err != nil {
			return err
		}
		if err := repo.Create(&row); err != nil {
			return err
		}
		return imagePPTSetDraftRefs(repo, userID, row.ID, "document", draft, nil)
	})
	s.storageMu.Unlock()
	if err != nil {
		return nil, imagePPTMapError(err)
	}
	return s.ImagePPTProjectDetail(userID, row.ID)
}
func (s *Service) SaveImagePPTProject(userID, id string, req ImagePPTSaveRequest) (*ImagePPTProject, error) {
	if err := validateImagePPTDraft(&req.ImagePPTDraft); err != nil {
		return nil, err
	}
	s.storageMu.Lock()
	err := s.repo.MutateImagePPT(userID, id, func(row *model.ImagePPTProject, repo *repository.Repository) error {
		if err := imagePPTRevision(row, req.ExpectedRevision); err != nil {
			return err
		}
		old, err := imagePPTDoc(row)
		if err != nil {
			return err
		}
		next := imagePPTDocument{ImagePPTDraft: req.ImagePPTDraft, States: map[string]imagePPTPageState{}}
		for _, p := range next.Pages {
			state, exists := old.States[p.ID]
			if next.AspectRatio != old.AspectRatio && state.AdoptedVersionID != "" && state.AdoptedAspectRatio == "" {
				state.AdoptedAspectRatio = old.AspectRatio
			}
			hash := imagePPTPageHash(next.ImagePPTDraft, p)
			if !exists {
				state.Revision = 1
			} else if hash != state.InputHash {
				state.Revision++
			}
			state.InputHash = hash
			next.States[p.ID] = state
		}
		deleted := []string{}
		for _, page := range old.Pages {
			if _, exists := next.States[page.ID]; !exists {
				deleted = append(deleted, page.ID)
			}
		}
		active, err := repo.ImagePPTActiveImagePages(userID, id, deleted)
		if err != nil {
			return err
		}
		if len(active) > 0 {
			return imagePPTError("image_ppt_page_busy", "待删除页面仍有图片任务进行中，请等待结束后再保存")
		}
		encoded := imagePPTEncode(next)
		if err := s.imagePPTQuota(repo, userID, int64(len(encoded)-len(row.DocumentJSON)), false); err != nil {
			return err
		}
		if err := imagePPTSetDraftRefs(repo, userID, id, "document", next.ImagePPTDraft, nil); err != nil {
			return err
		}
		row.Title = next.Title
		row.Revision++
		row.DocumentJSON = encoded
		row.UpdatedAt = time.Now().UTC()
		return repo.Save(row)
	})
	s.storageMu.Unlock()
	if err != nil {
		return nil, imagePPTMapError(err)
	}
	return s.ImagePPTProjectDetail(userID, id)
}
func (s *Service) DeleteImagePPTProject(userID, id string, expected int64) error {
	s.storageMu.Lock()
	defer s.storageMu.Unlock()
	return imagePPTMapError(s.repo.MutateImagePPT(userID, id, func(row *model.ImagePPTProject, repo *repository.Repository) error {
		if err := imagePPTRevision(row, expected); err != nil {
			return err
		}
		return repo.DeleteImagePPT(userID, id)
	}))
}
func (s *Service) DuplicateImagePPTProject(userID, id string, expected int64) (*ImagePPTProject, error) {
	var duplicateID string
	s.storageMu.Lock()
	err := s.repo.MutateImagePPT(userID, id, func(row *model.ImagePPTProject, repo *repository.Repository) error {
		if err := imagePPTRevision(row, expected); err != nil {
			return err
		}
		doc, err := imagePPTDoc(row)
		if err != nil {
			return err
		}
		versions, err := repo.ImagePPTVersions(userID, id)
		if err != nil {
			return err
		}
		now := time.Now().UTC()
		next := imagePPTDocument{ImagePPTDraft: doc.ImagePPTDraft, States: map[string]imagePPTPageState{}}
		next.Pages = append([]ImagePPTPageDraft{}, doc.Pages...)
		next.Title += " 副本"
		if len(next.Title) > 240 {
			next.Title = "演示文稿副本"
		}
		duplicateID = newID()
		copies := []model.ImagePPTVersion{}
		for i := range next.Pages {
			page := &next.Pages[i]
			oldID := page.ID
			page.ID = newID()
			state := imagePPTPageState{Revision: 1, InputHash: imagePPTPageHash(next.ImagePPTDraft, *page)}
			adopted := doc.States[oldID].AdoptedVersionID
			if adopted != "" {
				var source *model.ImagePPTVersion
				for j := range versions {
					if versions[j].ID == adopted && versions[j].PageID == oldID {
						source = &versions[j]
						break
					}
				}
				if source == nil {
					return imagePPTError("image_ppt_export_not_ready", "已采纳的图片快照不可用，无法复制")
				}
				copy := *source
				copy.ID, copy.ProjectID, copy.PageID = newID(), duplicateID, page.ID
				// A copied snapshot has lineage but no executable generation or task.
				copy.SourceVersionID, copy.GenerationID, copy.TaskID, copy.CreatedAt = source.ID, "", "", now
				copies = append(copies, copy)
				state.AdoptedVersionID = copy.ID
				state.AdoptedAspectRatio = doc.States[oldID].AdoptedAspectRatio
			}
			next.States[page.ID] = state
		}
		if err := validateImagePPTDraft(&next.ImagePPTDraft); err != nil {
			return err
		}
		created := model.ImagePPTProject{ID: duplicateID, UserID: userID, Title: next.Title, Revision: 1, DocumentJSON: imagePPTEncode(next), CreatedAt: now, UpdatedAt: now}
		if err := s.imagePPTQuota(repo, userID, int64(len(created.DocumentJSON)+512+len(copies)*1024), true); err != nil {
			return err
		}
		if err := repo.Create(&created); err != nil {
			return err
		}
		if err := imagePPTSetDraftRefs(repo, userID, duplicateID, "document", next.ImagePPTDraft, nil); err != nil {
			return err
		}
		for i := range copies {
			if err := repo.SetImagePPTResourceRefs(userID, duplicateID, "adopt:"+copies[i].PageID, []string{copies[i].ResourceID}); err != nil {
				return err
			}
			if err := repo.InsertImagePPTVersion(&copies[i]); err != nil {
				return err
			}
		}
		return nil
	})
	s.storageMu.Unlock()
	if err != nil {
		return nil, imagePPTMapError(err)
	}
	return s.ImagePPTProjectDetail(userID, duplicateID)
}

func (s *Service) ImagePPTProjectDetail(userID, id string) (*ImagePPTProject, error) {
	var out *ImagePPTProject
	err := s.repo.MutateImagePPT(userID, id, func(row *model.ImagePPTProject, repo *repository.Repository) error {
		doc, err := imagePPTDoc(row)
		if err != nil {
			return err
		}
		gens, err := repo.ImagePPTGenerations(userID, id)
		if err != nil {
			return err
		}
		taskIDs := []string{}
		for _, g := range gens {
			taskIDs = append(taskIDs, g.TaskID)
		}
		tasks, err := repo.ImagePPTTasks(userID, taskIDs)
		if err != nil {
			return err
		}
		byTask := map[string]model.Task{}
		for _, task := range tasks {
			byTask[task.ID] = task
		}
		for _, g := range gens {
			if task, ok := byTask[g.TaskID]; ok && task.Status == model.TaskStatusSucceeded {
				if err := s.registerImagePPTTaskOutput(repo, task, nil); err != nil {
					return err
				}
			}
		}
		versions, err := repo.ImagePPTVersions(userID, id)
		if err != nil {
			return err
		}
		out = &ImagePPTProject{ID: id, Revision: row.Revision, Title: doc.Title, AspectRatio: doc.AspectRatio, Outline: doc.Outline, Style: doc.Style, ReferenceResourceIDs: doc.ReferenceResourceIDs, ProjectAssets: doc.ProjectAssets, ElementDrafts: doc.ElementDrafts, Terminology: doc.Terminology, Plan: doc.Plan, SourceDocuments: doc.SourceDocuments, Pages: []ImagePPTPage{}, Generations: []ImagePPTGeneration{}, CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt}
		for _, p := range doc.Pages {
			state := doc.States[p.ID]
			page := ImagePPTPage{ImagePPTPageDraft: p, Revision: state.Revision, InputHash: state.InputHash, AdoptedVersionID: state.AdoptedVersionID, Versions: []ImagePPTVersion{}}
			for _, v := range versions {
				if v.PageID != p.ID {
					continue
				}
				view := imagePPTVersionView(v, state)
				page.Versions = append(page.Versions, view)
				if view.Adopted {
					page.Stale = view.Stale
				}
			}
			out.Pages = append(out.Pages, page)
		}
		for _, g := range gens {
			out.Generations = append(out.Generations, imagePPTGenerationView(g, byTask[g.TaskID], versions))
		}
		return nil
	})
	return out, imagePPTMapError(err)
}
func imagePPTVersionView(v model.ImagePPTVersion, state imagePPTPageState) ImagePPTVersion {
	view := ImagePPTVersion{ID: v.ID, PageID: v.PageID, GenerationID: v.GenerationID, TaskID: v.TaskID, ResourceID: v.ResourceID, URL: resourceFileURL(v.ResourceID), Width: v.Width, Height: v.Height, InputHash: v.InputHash, Stale: v.InputHash != state.InputHash, Adopted: v.ID == state.AdoptedVersionID, CreatedAt: v.CreatedAt}
	if v.SourceCanvasID != "" && v.SourceNodeID != "" {
		view.CanvasSource = &ImagePPTCanvasSource{CanvasID: v.SourceCanvasID, NodeID: v.SourceNodeID}
	}
	return view
}
func imagePPTGenerationView(g model.ImagePPTGeneration, task model.Task, versions []model.ImagePPTVersion) ImagePPTGeneration {
	out := ImagePPTGeneration{ID: g.ID, TaskID: g.TaskID, PageID: g.PageID, Purpose: g.Purpose, Revision: g.Revision, InputHash: g.InputHash, VersionIDs: []string{}, CreatedAt: g.CreatedAt, UpdatedAt: task.UpdatedAt, Status: string(task.Status), Progress: task.Progress, Stage: task.Stage, Error: task.Error}
	if imagePPTElementPurpose(g.Purpose) {
		var snapshot struct {
			Task CreateTaskRequest `json:"task"`
		}
		if json.Unmarshal([]byte(g.SnapshotJSON), &snapshot) == nil {
			out.ElementKey = stringValue(snapshot.Task.Input["imagePPTElementKey"])
		}
	}
	if task.ID == "" {
		out.Status = "unknown"
		out.Error = "暂时无法确认关联任务结果，请刷新核对后再操作"
		out.UpdatedAt = g.CreatedAt
	}
	for _, v := range versions {
		if v.GenerationID == g.ID {
			out.VersionIDs = append(out.VersionIDs, v.ID)
			if g.Purpose == "element_image" {
				out.ResourceID = v.ResourceID
			}
		}
	}
	if g.Purpose == imagePPTRegionPurpose && task.Status == model.TaskStatusSucceeded {
		var result any
		if json.Unmarshal([]byte(task.ResultJSON), &result) == nil {
			if ids := imagePPTResultResources(result); len(ids) > 0 {
				out.ResourceID = ids[0]
			}
		}
	}
	if imagePPTImagePurpose(g.Purpose) && task.Status == model.TaskStatusSucceeded && len(out.VersionIDs) == 0 && out.ResourceID == "" {
		out.Status = "failed"
		out.Error = "生成任务已完成，但未返回可用图片资源，请重新报价生成"
	}
	if !imagePPTImagePurpose(g.Purpose) && task.Status == model.TaskStatusSucceeded {
		var result map[string]any
		_ = json.Unmarshal([]byte(task.ResultJSON), &result)
		out.Proposal = stringValue(result["text"])
		if out.Proposal == "" {
			out.Proposal = task.TextDraft
		}
	}
	return out
}

// Only durable image resource IDs from generic worker results are accepted.
func imagePPTResultResources(value any) []string {
	seen := map[string]bool{}
	out := []string{}
	var walk func(any)
	walk = func(v any) {
		switch x := v.(type) {
		case map[string]any:
			id := stringValue(x["resourceId"])
			if id == "" {
				key := stringValue(x["storageKey"])
				if strings.HasPrefix(key, "resource:") {
					id = strings.TrimPrefix(key, "resource:")
				}
			}
			if id != "" && !seen[id] {
				seen[id] = true
				out = append(out, id)
			}
			// JSON object iteration must not determine candidate order.
			for _, key := range []string{"images", "data", "items", "outputs", "result", "image", "media"} {
				if child, ok := x[key]; ok {
					walk(child)
				}
			}
		case []any:
			for _, child := range x {
				walk(child)
			}
		}
	}
	walk(value)
	return out
}
func (s *Service) registerImagePPTTaskOutput(repo *repository.Repository, task model.Task, libraryPolicy *RuntimeResourcePolicy) error {
	g, err := repo.ImagePPTGenerationForTask(task.UserID, task.ID)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	if !imagePPTImagePurpose(g.Purpose) {
		return nil
	}
	// Serialize completion with page deletion; a late result must not restore a deleted page.
	err = repo.MutateImagePPT(task.UserID, g.ProjectID, func(row *model.ImagePPTProject, repo *repository.Repository) error {
		doc, err := imagePPTDoc(row)
		if err != nil {
			return err
		}
		found := g.Purpose == "element_image"
		for _, page := range doc.Pages {
			if page.ID == g.PageID {
				found = true
				break
			}
		}
		if !found {
			return nil
		}
		var result any
		if err := json.Unmarshal([]byte(task.ResultJSON), &result); err != nil {
			return err
		}
		ids := []string{}
		resources := map[string]*model.Resource{}
		for _, id := range imagePPTResultResources(result) {
			resource, err := repo.ResourceForUser(task.UserID, id)
			if errors.Is(err, gorm.ErrRecordNotFound) {
				continue
			}
			if err != nil {
				return err
			}
			if resource.Status != "ready" || resource.Kind != "image" || resource.Width <= 0 || resource.Height <= 0 {
				continue
			}
			ids = append(ids, id)
			resources[id] = resource
		}
		if len(ids) == 0 {
			return nil
		}
		if g.Purpose == "element_image" {
			ids = ids[:1]
		}
		if err := repo.SetImagePPTResourceRefs(task.UserID, g.ProjectID, "output:"+g.ID, ids); err != nil {
			return err
		}
		if g.Purpose == imagePPTRegionPurpose {
			// Keep the raw edit as a resource without creating a slide or library version.
			return nil
		}
		writer := &Service{repo: repo}
		for index, id := range ids {
			resource := resources[id]
			// Reference image candidates have no slide identity and never appear in the slide review list.
			pageID := g.PageID
			if g.Purpose == "element_image" {
				pageID = ""
			}
			v := model.ImagePPTVersion{ID: newID(), UserID: task.UserID, ProjectID: g.ProjectID, PageID: pageID, GenerationID: g.ID, TaskID: task.ID, ResourceID: id, InputHash: g.InputHash, Width: resource.Width, Height: resource.Height, CreatedAt: task.CreatedAt}
			if task.CompletedAt != nil {
				v.CreatedAt = *task.CompletedAt
			}
			if err := repo.InsertImagePPTVersion(&v); err != nil {
				return err
			}
			if libraryPolicy != nil && g.Purpose == "image" {
				if err := writer.registerGeneratedMediaAsset(task, resource, "image", index, len(ids), "", *libraryPolicy); err != nil {
					return err
				}
			}
		}
		return nil
	})
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil
	}
	return err
}

func imagePPTAdoptionCandidate(repo *repository.Repository, userID, projectID, pageID, versionID, hash string) (*model.ImagePPTVersion, error) {
	versions, err := repo.ImagePPTVersions(userID, projectID)
	if err != nil {
		return nil, err
	}
	for _, version := range versions {
		if version.ID == versionID && version.PageID == pageID {
			if version.InputHash != hash {
				return nil, imagePPTError("image_ppt_candidate_outdated", "候选图片基于旧内容生成，请重新生成")
			}
			return &version, nil
		}
	}
	return nil, kernel.NotFound("候选版本不存在")
}

func (s *Service) AdoptImagePPTVersion(userID, id, pageID string, req ImagePPTAdoptRequest) (*ImagePPTProject, error) {
	return s.AdoptImagePPTVersions(userID, id, ImagePPTBatchAdoptRequest{
		ExpectedRevision: req.ExpectedRevision,
		Selections:       []ImagePPTAdoptSelection{{PageID: pageID, VersionID: req.VersionID}},
	})
}

func (s *Service) AdoptImagePPTVersions(userID, id string, req ImagePPTBatchAdoptRequest) (*ImagePPTProject, error) {
	if len(req.Selections) == 0 || len(req.Selections) > 80 {
		return nil, BadAuthRequest("请选择 1–80 页候选")
	}
	compositions := make(map[string]*model.Resource, len(req.Selections))
	for _, selection := range req.Selections {
		if _, exists := compositions[selection.PageID]; exists || selection.PageID == "" || selection.VersionID == "" {
			return nil, BadAuthRequest("须为每个不重复的页面选择一个候选")
		}
		composition, err := s.imagePPTPrepareComposition(userID, id, selection.PageID, ImagePPTAdoptRequest{ExpectedRevision: req.ExpectedRevision, VersionID: selection.VersionID})
		if err != nil {
			return nil, imagePPTMapError(err)
		}
		compositions[selection.PageID] = composition
	}
	s.storageMu.Lock()
	err := s.repo.MutateImagePPT(userID, id, func(row *model.ImagePPTProject, repo *repository.Repository) error {
		if err := imagePPTRevision(row, req.ExpectedRevision); err != nil {
			return err
		}
		doc, err := imagePPTDoc(row)
		if err != nil {
			return err
		}
		for _, selection := range req.Selections {
			pageID := selection.PageID
			state, ok := doc.States[pageID]
			if !ok {
				return kernel.NotFound("页面不存在")
			}
			found, err := imagePPTAdoptionCandidate(repo, userID, id, pageID, selection.VersionID, state.InputHash)
			if err != nil {
				return err
			}
			if composition := compositions[pageID]; composition != nil {
				derived := *found
				derived.ID, derived.SourceVersionID, derived.GenerationID = newID(), found.ID, ""
				derived.SourceCanvasID, derived.SourceNodeID = "", ""
				derived.ResourceID, derived.Width, derived.Height = composition.ID, composition.Width, composition.Height
				derived.CreatedAt = time.Now().UTC()
				if err := repo.InsertImagePPTVersion(&derived); err != nil {
					return err
				}
				if err := repo.SetImagePPTResourceRefs(userID, id, "composition:"+derived.ID, []string{composition.ID}); err != nil {
					return err
				}
				found = &derived
			}
			if err := repo.SetImagePPTResourceRefs(userID, id, "adopt:"+pageID, []string{found.ResourceID}); err != nil {
				return err
			}
			state.AdoptedVersionID = found.ID
			state.AdoptedAspectRatio = doc.AspectRatio
			doc.States[pageID] = state
		}
		row.DocumentJSON = imagePPTEncode(doc)
		row.Revision++
		row.UpdatedAt = time.Now().UTC()
		return repo.Save(row)
	})
	s.storageMu.Unlock()
	if err != nil {
		return nil, imagePPTMapError(err)
	}
	return s.ImagePPTProjectDetail(userID, id)
}

func (s *Service) CreateImagePPTExportManifest(userID, id string, req ImagePPTExportRequest) (*ImagePPTExportManifest, error) {
	var out *ImagePPTExportManifest
	s.storageMu.Lock()
	err := s.repo.MutateImagePPT(userID, id, func(row *model.ImagePPTProject, repo *repository.Repository) error {
		preflight, pages, err := s.imagePPTExportPreflight(repo, row, req)
		if err != nil {
			return err
		}
		if err := imagePPTExportPreflightError(preflight); err != nil {
			return err
		}
		doc, err := imagePPTDoc(row)
		if err != nil {
			return err
		}
		out = &ImagePPTExportManifest{ID: newID(), ProjectID: id, Revision: row.Revision, Title: doc.Title, AspectRatio: doc.AspectRatio, CreatedAt: time.Now().UTC(), Pages: pages}
		refs := []string{}
		for _, page := range pages {
			refs = append(refs, page.ResourceID)
		}
		encoded := imagePPTEncode(out)
		if err := s.imagePPTQuota(repo, userID, int64(len(encoded)+512), false); err != nil {
			return err
		}
		if err := repo.SetImagePPTResourceRefs(userID, id, "export:"+out.ID, refs); err != nil {
			return err
		}
		return repo.Create(&model.ImagePPTExportSnapshot{ID: out.ID, UserID: userID, ProjectID: id, Revision: row.Revision, ManifestJSON: encoded, CreatedAt: out.CreatedAt})
	})
	s.storageMu.Unlock()
	if err != nil {
		return nil, imagePPTMapError(err)
	}
	return out, nil
}
