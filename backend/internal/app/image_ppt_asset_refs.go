package app

import (
	"encoding/json"
	"errors"
	"sort"
	"strings"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

func imagePPTValidateAssetRefs(page *ImagePPTPageDraft) error {
	if len(page.AssetRefs) > 256 {
		return imagePPTAssetError(400, "image_ppt_asset_reference_invalid", "页面素材引用过多")
	}
	seen := map[string]bool{}
	for i := range page.AssetRefs {
		ref := &page.AssetRefs[i]
		ref.AssetID, ref.VersionID = strings.TrimSpace(ref.AssetID), strings.TrimSpace(ref.VersionID)
		if !repository.IsImagePPTAssetID(ref.AssetID) || len(ref.AssetID) > 80 || ref.VersionID == "" || len(ref.VersionID) > 80 || strings.ContainsAny(ref.AssetID+ref.VersionID, "/\\\x00\r\n") || seen[ref.AssetID] {
			return imagePPTAssetError(400, "image_ppt_asset_reference_invalid", "页面素材须为不重复的固定素材与版本引用")
		}
		seen[ref.AssetID] = true
		if ref.Usage != "" && ref.Usage != "background" {
			return imagePPTAssetError(400, "image_ppt_asset_reference_invalid", "参考元素用途无效")
		}
		if ref.AssetID == page.OriginalAssetID {
			ref.Usage = ""
		}
	}
	if page.OriginalAssetID != "" && !seen[page.OriginalAssetID] {
		return imagePPTAssetError(400, "image_ppt_asset_reference_invalid", "原样合成图片必须是本页已绑定的固定素材")
	}
	if len(page.AssetRefs) == 0 {
		page.AssetRefs = nil
		return nil
	}
	sort.Slice(page.AssetRefs, func(i, j int) bool { return page.AssetRefs[i].AssetID < page.AssetRefs[j].AssetID })
	return nil
}

func imagePPTResolveAssetRef(repo *repository.Repository, userID string, ref ImagePPTAssetRef) (*model.Resource, error) {
	asset, err := repo.AssetForUser(userID, ref.AssetID)
	if err != nil {
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, err
		}
		return nil, imagePPTAssetError(404, "image_ppt_asset_not_found", "素材不存在或无权访问")
	}
	if _, err := imagePPTAssetMetadataFor(asset); err != nil {
		return nil, err
	}
	version, err := repo.AssetVersion(ref.VersionID)
	if err != nil {
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, err
		}
		return nil, imagePPTAssetError(404, "image_ppt_asset_version_not_found", "素材版本不存在或不属于该素材")
	}
	if version.AssetID != asset.ID {
		return nil, imagePPTAssetError(404, "image_ppt_asset_version_not_found", "素材版本不存在或不属于该素材")
	}
	var definition imagePPTAssetDefinition
	if err := json.Unmarshal([]byte(version.DefinitionJSON), &definition); err != nil || definition.SchemaVersion != 1 || definition.ResourceID == "" {
		return nil, imagePPTAssetError(409, "image_ppt_asset_reference_invalid", "素材版本资源绑定无效")
	}
	reps, err := repo.AssetRepresentations(version.ID)
	if err != nil {
		return nil, err
	}
	if len(reps) != 1 || reps[0].Role != "primary" || reps[0].ResourceID != definition.ResourceID {
		return nil, imagePPTAssetError(409, "image_ppt_asset_reference_invalid", "素材版本资源绑定无效")
	}
	return imagePPTAssetResource(repo, userID, definition.ResourceID)
}

func imagePPTUniqueReferences(ids []string) []string {
	out := []string{}
	seen := map[string]bool{}
	for _, id := range ids {
		if !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	return out
}

// Resolves immutable pairs, never Asset.PrimaryVersionID or catalog display fields.
// The 32 limit applies after all three input sources have been merged by resource.
func imagePPTPageReferenceIDs(repo *repository.Repository, userID string, draft ImagePPTDraft, page ImagePPTPageDraft, cache map[ImagePPTAssetRef]string) ([]string, error) {
	ids := append(append([]string{}, draft.ReferenceResourceIDs...), page.ReferenceResourceIDs...)
	for _, ref := range page.AssetRefs {
		id, ok := cache[ref]
		if !ok {
			resource, err := imagePPTResolveAssetRef(repo, userID, ref)
			if err != nil {
				return nil, err
			}
			id = resource.ID
			cache[ref] = id
		}
		ids = append(ids, id)
	}
	ids = imagePPTUniqueReferences(ids)
	if len(ids) > 32 {
		return nil, imagePPTAssetError(400, "image_ppt_reference_limit", "全局、页面与素材版本合并去重后的参考图片不能超过32张")
	}
	return ids, nil
}
func imagePPTResolvedDraftRefs(repo *repository.Repository, userID string, draft ImagePPTDraft) ([]string, error) {
	ids := imagePPTUniqueReferences(draft.ReferenceResourceIDs)
	if len(ids) > 32 {
		return nil, imagePPTAssetError(400, "image_ppt_reference_limit", "全局参考图片去重后不能超过32张")
	}
	cache := map[ImagePPTAssetRef]string{}
	if len(draft.ProjectAssets) > 256 {
		return nil, BadAuthRequest("项目素材不能超过256项")
	}
	projectAssets := map[string]bool{}
	for _, ref := range draft.ProjectAssets {
		if projectAssets[ref.AssetID] {
			return nil, BadAuthRequest("项目素材不能重复")
		}
		projectAssets[ref.AssetID] = true
		resource, err := imagePPTResolveAssetRef(repo, userID, ref)
		if err != nil {
			return nil, err
		}
		cache[ref] = resource.ID
		ids = append(ids, resource.ID)
	}
	for _, page := range draft.Pages {
		refs, err := imagePPTPageReferenceIDs(repo, userID, draft, page, cache)
		if err != nil {
			return nil, err
		}
		ids = append(ids, refs...)
	}
	return imagePPTUniqueReferences(ids), nil
}

func imagePPTPinReview(repo *repository.Repository, userID, projectID string, doc imagePPTDocument, pageID string, raw CreateTaskRequest, old *model.ImagePPTGeneration) (CreateTaskRequest, error) {
	var references any
	if old == nil {
		state := doc.States[pageID]
		version, err := imagePPTAdoptionCandidate(repo, userID, projectID, pageID, state.AdoptedVersionID, state.InputHash)
		if err != nil {
			return raw, err
		}
		references = []any{map[string]any{"storageKey": "resource:" + version.ResourceID}}
	} else {
		var snapshot struct {
			Task CreateTaskRequest `json:"task"`
		}
		if err := json.Unmarshal([]byte(old.SnapshotJSON), &snapshot); err != nil {
			return raw, err
		}
		references = snapshot.Task.Input["referenceImages"]
	}
	input := make(map[string]any, len(raw.Input)+1)
	for key, value := range raw.Input {
		input[key] = value
	}
	input["referenceImages"] = references
	raw.Input = input
	return raw, nil
}

func imagePPTPinTaskReferences(repo *repository.Repository, userID string, doc imagePPTDocument, pageID, purpose string, raw CreateTaskRequest) (CreateTaskRequest, error) {
	if purpose != "image" {
		return raw, nil
	}
	for _, page := range doc.Pages {
		if page.ID != pageID {
			continue
		}
		cache := map[ImagePPTAssetRef]string{}
		ids, err := imagePPTPageReferenceIDs(repo, userID, doc.ImagePPTDraft, page, cache)
		if err != nil {
			return raw, err
		}
		if len(page.AssetRefs) == 0 {
			return raw, nil
		}
		if ref, ok := imagePPTOriginalRef(page); ok {
			originalID := cache[ref]
			filtered := ids[:0]
			for _, id := range ids {
				if id != originalID {
					filtered = append(filtered, id)
				}
			}
			ids = filtered
		}
		// New fixed-reference pages must not silently mix in a client's latest image.
		if supplied, exists := raw.Input["referenceImages"]; exists {
			items, ok := supplied.([]any)
			if !ok {
				return raw, imagePPTAssetError(400, "image_ppt_asset_reference_invalid", "参考图片须与页面固定版本一致")
			}
			if len(items) > 0 {
				actual := []string{}
				for _, item := range items {
					value, ok := item.(map[string]any)
					if !ok || !strings.HasPrefix(stringValue(value["storageKey"]), "resource:") {
						return raw, imagePPTAssetError(400, "image_ppt_asset_reference_invalid", "参考图片须与页面固定版本一致")
					}
					actual = append(actual, strings.TrimPrefix(stringValue(value["storageKey"]), "resource:"))
				}
				actual = imagePPTUniqueReferences(actual)
				wanted := map[string]bool{}
				for _, id := range ids {
					wanted[id] = true
				}
				if len(actual) != len(wanted) {
					return raw, imagePPTAssetError(400, "image_ppt_asset_reference_invalid", "参考图片须与页面固定版本一致")
				}
				for _, id := range actual {
					if !wanted[id] {
						return raw, imagePPTAssetError(400, "image_ppt_asset_reference_invalid", "参考图片须与页面固定版本一致")
					}
				}
			}
		}
		input := map[string]any{}
		for key, value := range raw.Input {
			input[key] = value
		}
		media := []any{}
		for _, id := range ids {
			media = append(media, map[string]any{"storageKey": "resource:" + id})
		}
		input["referenceImages"] = media
		raw.Input = input
		return raw, nil
	}
	return raw, nil
}

func imagePPTAssetImpactFor(repo *repository.Repository, userID string, row *model.ImagePPTProject, doc imagePPTDocument, assetID string, req ImagePPTAssetApplyRequest) (*ImagePPTAssetImpact, ImagePPTDraft, error) {
	if err := imagePPTRevision(row, req.ExpectedRevision); err != nil {
		return nil, doc.ImagePPTDraft, err
	}
	bad := func() (*ImagePPTAssetImpact, ImagePPTDraft, error) {
		return nil, doc.ImagePPTDraft, imagePPTAssetError(400, "image_ppt_asset_reference_invalid", "须显式选择1–80个有效且不重复的页面，以及bind或switch模式")
	}
	if len(req.PageIDs) == 0 || len(req.PageIDs) > 80 || (req.Mode != "bind" && req.Mode != "switch") {
		return bad()
	}
	selected := map[string]bool{}
	known := map[string]bool{}
	for _, page := range doc.Pages {
		known[page.ID] = true
	}
	for _, id := range req.PageIDs {
		if !known[id] || selected[id] {
			return bad()
		}
		selected[id] = true
	}
	if _, err := imagePPTResolveAssetRef(repo, userID, ImagePPTAssetRef{AssetID: assetID, VersionID: req.VersionID}); err != nil {
		return nil, doc.ImagePPTDraft, err
	}
	versions, err := repo.ImagePPTVersions(userID, row.ID)
	if err != nil {
		return nil, doc.ImagePPTDraft, err
	}
	adoptedHashes := map[string]string{}
	for _, version := range versions {
		adoptedHashes[version.ID] = version.InputHash
	}
	next := doc.ImagePPTDraft
	next.Pages = append([]ImagePPTPageDraft{}, doc.Pages...)
	out := &ImagePPTAssetImpact{ProjectID: row.ID, Revision: row.Revision, AssetID: assetID, VersionID: req.VersionID, Mode: req.Mode, PageIDs: []string{}, ChangedPageIDs: []string{}, Pages: []ImagePPTAssetImpactPage{}}
	for i := range next.Pages {
		page := &next.Pages[i]
		current := ""
		usage := ""
		for _, ref := range page.AssetRefs {
			if ref.AssetID == assetID {
				current = ref.VersionID
				usage = ref.Usage
			}
		}
		status := "unselected"
		if selected[page.ID] {
			out.PageIDs = append(out.PageIDs, page.ID)
			switch {
			case current == req.VersionID:
				status = "alreadyTarget"
			case current == "" && req.Mode == "switch":
				status = "skipped"
			default:
				status = "changed"
				refs := []ImagePPTAssetRef{}
				for _, ref := range page.AssetRefs {
					if ref.AssetID != assetID {
						refs = append(refs, ref)
					}
				}
				page.AssetRefs = append(refs, ImagePPTAssetRef{AssetID: assetID, VersionID: req.VersionID, Usage: usage})
				if err := imagePPTValidateAssetRefs(page); err != nil {
					return nil, next, err
				}
				out.ChangedPageIDs = append(out.ChangedPageIDs, page.ID)
			}
		}
		state := doc.States[page.ID]
		out.Pages = append(out.Pages, ImagePPTAssetImpactPage{PageID: page.ID, PageNumber: i + 1, CurrentVersionID: current, TargetVersionID: req.VersionID, Status: status, WillBeStale: state.AdoptedVersionID != "" && adoptedHashes[state.AdoptedVersionID] != imagePPTPageHash(next, *page)})
	}
	if _, err := imagePPTResolvedDraftRefs(repo, userID, next); err != nil {
		return nil, next, err
	}
	return out, next, nil
}

func (s *Service) PreviewImagePPTAssetImpact(userID, id, assetID string, req ImagePPTAssetApplyRequest) (*ImagePPTAssetImpact, error) {
	var out *ImagePPTAssetImpact
	err := s.repo.InspectImagePPT(userID, id, func(row *model.ImagePPTProject, repo *repository.Repository) error {
		doc, err := imagePPTDoc(row)
		if err != nil {
			return err
		}
		out, _, err = imagePPTAssetImpactFor(repo, userID, row, doc, assetID, req)
		return err
	})
	return out, imagePPTMapError(err)
}
func (s *Service) ApplyImagePPTAsset(userID, id, assetID string, req ImagePPTAssetApplyRequest) (*ImagePPTAssetApplyResult, error) {
	var impact *ImagePPTAssetImpact
	var project *ImagePPTProject
	s.storageMu.Lock()
	err := s.repo.MutateImagePPT(userID, id, func(row *model.ImagePPTProject, repo *repository.Repository) error {
		doc, err := imagePPTDoc(row)
		if err != nil {
			return err
		}
		var next ImagePPTDraft
		impact, next, err = imagePPTAssetImpactFor(repo, userID, row, doc, assetID, req)
		if err != nil {
			return err
		}
		if len(impact.ChangedPageIDs) == 0 {
			return imagePPTError("image_ppt_asset_no_changes", "所选页面没有需要切换的素材版本")
		}
		if err := validateImagePPTDraft(&next); err != nil {
			return err
		}
		refs, err := imagePPTResolvedDraftRefs(repo, userID, next)
		if err != nil {
			return err
		}
		changed := map[string]bool{}
		for _, pageID := range impact.ChangedPageIDs {
			changed[pageID] = true
		}
		for _, page := range next.Pages {
			if !changed[page.ID] {
				continue
			}
			state := doc.States[page.ID]
			state.InputHash = imagePPTPageHash(next, page)
			state.Revision++
			doc.States[page.ID] = state
		}
		doc.ImagePPTDraft = next
		encoded := imagePPTEncode(doc)
		if err := s.imagePPTQuota(repo, userID, int64(len(encoded)-len(row.DocumentJSON)), false); err != nil {
			return err
		}
		if err := repo.SetImagePPTResourceRefs(userID, id, "document", refs); err != nil {
			return err
		}
		row.DocumentJSON, row.UpdatedAt = encoded, time.Now().UTC()
		row.Revision++
		if err := repo.Save(row); err != nil {
			return err
		}
		project, err = imagePPTProjectSnapshot(repo, row, doc)
		return err
	})
	s.storageMu.Unlock()
	if err != nil {
		return nil, imagePPTMapError(err)
	}
	return &ImagePPTAssetApplyResult{Project: project, Impact: impact}, nil
}

func imagePPTFrozenGenerationDocument(generation *model.ImagePPTGeneration) (imagePPTDocument, error) {
	var snapshot struct {
		Document ImagePPTDraft `json:"document"`
	}
	if generation.SnapshotJSON == "" {
		return imagePPTDocument{}, nil
	}
	if err := json.Unmarshal([]byte(generation.SnapshotJSON), &snapshot); err != nil {
		return imagePPTDocument{}, err
	}
	if generation.Purpose == imagePPTRegionPurpose {
		return imagePPTDocument{ImagePPTDraft: snapshot.Document}, nil
	}
	for _, page := range snapshot.Document.Pages {
		if len(page.AssetRefs) > 0 {
			return imagePPTDocument{ImagePPTDraft: snapshot.Document}, nil
		}
	}
	// Legacy idempotent replay keeps the original safe-task bytes and old limits.
	return imagePPTDocument{}, nil
}

func imagePPTSetDraftRefs(repo *repository.Repository, userID, projectID, scope string, draft ImagePPTDraft, extra []string) error {
	ids, err := imagePPTResolvedDraftRefs(repo, userID, draft)
	if err != nil {
		return err
	}
	if err := repo.SetImagePPTResourceRefs(userID, projectID, scope, append(ids, extra...)); err != nil {
		return err
	}
	if scope != "document" {
		return nil
	}
	files := make([]string, 0, len(draft.SourceDocuments))
	for _, document := range draft.SourceDocuments {
		files = append(files, document.ResourceID)
	}
	return repo.SetImagePPTSourceDocumentRefs(userID, projectID, files)
}

// Unlike the ordinary detail endpoint, this renderer never registers task outputs.
func imagePPTProjectSnapshot(repo *repository.Repository, row *model.ImagePPTProject, doc imagePPTDocument) (*ImagePPTProject, error) {
	gens, err := repo.ImagePPTGenerations(row.UserID, row.ID)
	if err != nil {
		return nil, err
	}
	versions, err := repo.ImagePPTVersions(row.UserID, row.ID)
	if err != nil {
		return nil, err
	}
	taskIDs := []string{}
	for _, gen := range gens {
		taskIDs = append(taskIDs, gen.TaskID)
	}
	tasks, err := repo.ImagePPTTasks(row.UserID, taskIDs)
	if err != nil {
		return nil, err
	}
	byTask := map[string]model.Task{}
	for _, task := range tasks {
		byTask[task.ID] = task
	}
	out := &ImagePPTProject{ID: row.ID, Revision: row.Revision, Title: doc.Title, AspectRatio: doc.AspectRatio, Outline: doc.Outline, Style: doc.Style, ReferenceResourceIDs: doc.ReferenceResourceIDs, ProjectAssets: doc.ProjectAssets, ElementDrafts: doc.ElementDrafts, Terminology: doc.Terminology, Plan: doc.Plan, SourceDocuments: doc.SourceDocuments, Pages: []ImagePPTPage{}, Generations: []ImagePPTGeneration{}, CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt}
	for _, draft := range doc.Pages {
		state := doc.States[draft.ID]
		page := ImagePPTPage{ImagePPTPageDraft: draft, Revision: state.Revision, InputHash: state.InputHash, AdoptedVersionID: state.AdoptedVersionID, Versions: []ImagePPTVersion{}}
		for _, version := range versions {
			if version.PageID != draft.ID {
				continue
			}
			view := imagePPTVersionView(version, state)
			page.Versions = append(page.Versions, view)
			if view.Adopted {
				page.Stale = view.Stale
			}
		}
		out.Pages = append(out.Pages, page)
	}
	for _, gen := range gens {
		out.Generations = append(out.Generations, imagePPTGenerationView(gen, byTask[gen.TaskID], versions))
	}
	return out, nil
}
