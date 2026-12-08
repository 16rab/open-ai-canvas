package app

import (
	"encoding/json"
	"errors"
	"strings"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/kernel"
	"yingce/backend/internal/model"
	"yingce/backend/internal/platform"
	"yingce/backend/internal/repository"
)

type imagePPTAssetMetadata struct {
	SchemaVersion int    `json:"schemaVersion"`
	Category      string `json:"category"`
	Note          string `json:"note"`
	Prompt        string `json:"prompt,omitempty"`
}
type imagePPTAssetDefinition struct {
	SchemaVersion int    `json:"imagePptAssetVersion"`
	ResourceID    string `json:"resourceId"`
	Width         int    `json:"width"`
	Height        int    `json:"height"`
}

func imagePPTAssetError(status int, reason, message string) error {
	return &kernel.AppError{Status: status, Code: status, Reason: kernel.ErrorReason(reason), Message: message}
}
func imagePPTAssetMetadataFor(asset *model.Asset) (imagePPTAssetMetadata, error) {
	var payload struct {
		ImagePPT imagePPTAssetMetadata `json:"imagePpt"`
	}
	if asset == nil || !repository.IsImagePPTAssetID(asset.ID) || asset.Kind != "image" {
		return payload.ImagePPT, imagePPTAssetError(404, "image_ppt_asset_not_found", "素材不存在或无权访问")
	}
	if err := json.Unmarshal([]byte(asset.PayloadJSON), &payload); err != nil || payload.ImagePPT.SchemaVersion != 1 {
		return payload.ImagePPT, imagePPTAssetError(409, "image_ppt_asset_reference_invalid", "受管素材目录数据无效")
	}
	return payload.ImagePPT, nil
}
func imagePPTValidateAssetMetadata(title, category, note *string) error {
	*title, *category, *note = strings.TrimSpace(*title), strings.TrimSpace(*category), strings.TrimSpace(*note)
	if *category == "" {
		*category = "other"
	}
	if *title == "" || len(*title) > 240 || len(*note) > 2000 {
		return BadAuthRequest("素材标题须为1–240字节，备注不超过2000字节")
	}
	switch *category {
	case "logo", "product", "character", "background", "style", "other":
		return nil
	default:
		return BadAuthRequest("素材用途分类无效")
	}
}
func imagePPTAssetPayload(asset *model.Asset, meta imagePPTAssetMetadata, versions []ImagePPTAssetVersion, resource *model.Resource) string {
	data := map[string]any{}
	coverURL := ""
	if len(versions) > 0 {
		latest := versions[len(versions)-1]
		data = map[string]any{"storageKey": "resource:" + latest.ResourceID, "dataUrl": "", "url": latest.URL, "width": latest.Width, "height": latest.Height, "bytes": int64(0), "mimeType": "image/*", "source": "uploaded"}
		// Metadata edits preserve the latest resource's recorded media metadata.
		var previous struct {
			Data map[string]any `json:"data"`
		}
		if json.Unmarshal([]byte(asset.PayloadJSON), &previous) == nil && previous.Data["storageKey"] == data["storageKey"] {
			for _, key := range []string{"bytes", "mimeType"} {
				if value, ok := previous.Data[key]; ok {
					data[key] = value
				}
			}
		}
		if resource != nil && resource.ID == latest.ResourceID {
			data["bytes"] = resource.Size
			if strings.TrimSpace(resource.MimeType) != "" {
				data["mimeType"] = resource.MimeType
			}
		}
		coverURL = latest.URL
	}
	return imagePPTEncode(map[string]any{"id": asset.ID, "kind": "image", "title": asset.Title, "category": string(model.AssetCategoryMaterial), "status": string(model.AssetVersionStatusConfirmed), "primaryVersionId": asset.PrimaryVersionID, "coverUrl": coverURL, "tags": []string{}, "data": data, "imagePpt": meta, "imagePptVersions": versions, "createdAt": asset.CreatedAt, "updatedAt": asset.UpdatedAt})
}

func imagePPTAssetCatalogView(repo *repository.Repository, userID string, row *model.ImagePPTProject, doc imagePPTDocument) (*ImagePPTAssetCatalog, error) {
	assets, versions, representations, err := repo.ImagePPTAssetRecords(userID)
	if err != nil {
		return nil, err
	}
	out := &ImagePPTAssetCatalog{ProjectID: row.ID, Revision: row.Revision, Assets: []ImagePPTAsset{}}
	byVersion := map[string][]model.AssetRepresentation{}
	for _, representation := range representations {
		byVersion[representation.AssetVersionID] = append(byVersion[representation.AssetVersionID], representation)
	}
	for i := range assets {
		asset := &assets[i]
		meta, err := imagePPTAssetMetadataFor(asset)
		if err != nil {
			return nil, err
		}
		view := ImagePPTAsset{ID: asset.ID, Title: asset.Title, Kind: "image", Category: meta.Category, Note: meta.Note, Prompt: meta.Prompt, Versions: []ImagePPTAssetVersion{}, Usages: []ImagePPTAssetUsage{}, CreatedAt: asset.CreatedAt, UpdatedAt: asset.UpdatedAt}
		for _, version := range versions {
			if version.AssetID != asset.ID {
				continue
			}
			var definition imagePPTAssetDefinition
			if err := json.Unmarshal([]byte(version.DefinitionJSON), &definition); err != nil || definition.SchemaVersion != 1 || definition.ResourceID == "" {
				return nil, imagePPTAssetError(409, "image_ppt_asset_reference_invalid", "素材版本数据无效")
			}
			reps := byVersion[version.ID]
			if len(reps) != 1 || reps[0].Role != "primary" || reps[0].ResourceID != definition.ResourceID {
				return nil, imagePPTAssetError(409, "image_ppt_asset_reference_invalid", "素材版本资源绑定无效")
			}
			view.Versions = append(view.Versions, ImagePPTAssetVersion{ID: version.ID, Version: version.Version, ResourceID: definition.ResourceID, URL: resourceFileURL(definition.ResourceID), Width: definition.Width, Height: definition.Height, Note: version.Note, CreatedAt: version.CreatedAt})
			view.LatestVersionID = version.ID
		}
		if len(view.Versions) == 0 {
			return nil, imagePPTAssetError(409, "image_ppt_asset_reference_invalid", "素材没有固定资源版本")
		}
		out.Assets = append(out.Assets, view)
	}
	// Page usages and project revisions do not belong to the account catalog CAS.
	out.CatalogRevision = imagePPTHash(struct {
		Owner  string
		Assets []ImagePPTAsset
	}{userID, out.Assets})
	for i := range out.Assets {
		for pageIndex, page := range doc.Pages {
			for _, ref := range page.AssetRefs {
				if ref.AssetID == out.Assets[i].ID {
					out.Assets[i].Usages = append(out.Assets[i].Usages, ImagePPTAssetUsage{PageID: page.ID, PageNumber: pageIndex + 1, VersionID: ref.VersionID})
				}
			}
		}
	}
	return out, nil
}

func (s *Service) ImagePPTAssetCatalog(userID, id string) (*ImagePPTAssetCatalog, error) {
	var out *ImagePPTAssetCatalog
	err := s.repo.InspectImagePPT(userID, id, func(row *model.ImagePPTProject, repo *repository.Repository) error {
		if err := repo.LockImagePPTAssetCatalog(userID, false); err != nil {
			return err
		}
		doc, err := imagePPTDoc(row)
		if err != nil {
			return err
		}
		out, err = imagePPTAssetCatalogView(repo, userID, row, doc)
		return err
	})
	return out, imagePPTMapError(err)
}
func (s *Service) mutateImagePPTAssetCatalog(userID, id, expected string, write func(*repository.Repository, *ImagePPTAssetCatalog) error) (*ImagePPTAssetCatalog, error) {
	var out *ImagePPTAssetCatalog
	s.storageMu.Lock()
	defer s.storageMu.Unlock()
	err := s.repo.MutateImagePPT(userID, id, func(row *model.ImagePPTProject, repo *repository.Repository) error {
		if err := repo.LockImagePPTAssetCatalog(userID, true); err != nil {
			return err
		}
		doc, err := imagePPTDoc(row)
		if err != nil {
			return err
		}
		catalog, err := imagePPTAssetCatalogView(repo, userID, row, doc)
		if err != nil {
			return err
		}
		if expected == "" || expected != catalog.CatalogRevision {
			return imagePPTError("image_ppt_asset_catalog_conflict", "素材目录已更新，请重新读取后重试")
		}
		if err := write(repo, catalog); err != nil {
			return err
		}
		out, err = imagePPTAssetCatalogView(repo, userID, row, doc)
		return err
	})
	return out, imagePPTMapError(err)
}
func imagePPTAssetViewByID(catalog *ImagePPTAssetCatalog, id string) (*ImagePPTAsset, error) {
	for i := range catalog.Assets {
		if catalog.Assets[i].ID == id {
			return &catalog.Assets[i], nil
		}
	}
	return nil, imagePPTAssetError(404, "image_ppt_asset_not_found", "素材不存在或无权访问")
}
func imagePPTAssetResource(repo *repository.Repository, userID, id string) (*model.Resource, error) {
	resource, err := repo.ResourceForUser(userID, strings.TrimSpace(id))
	if err != nil {
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, err
		}
		return nil, imagePPTAssetError(409, "image_ppt_asset_resource_not_ready", "素材图片不存在、未就绪或无权访问")
	}
	if resource.Kind != "image" || resource.Status != "ready" || resource.Width <= 0 || resource.Height <= 0 {
		return nil, imagePPTAssetError(409, "image_ppt_asset_resource_not_ready", "素材必须是当前账号已就绪的有效图片")
	}
	return resource, nil
}
func imagePPTAssetQuota(repo *repository.Repository, userID string, incoming int64, creating bool) error {
	policy, err := platform.New(repo, nil, nil).RuntimePolicy()
	if err != nil {
		return err
	}
	usage, err := repo.UserStructuredStorageUsage(userID)
	if err != nil {
		return err
	}
	return validateStructuredStorageQuotaWithPolicy(usage, "asset", creating, incoming, policy.Resource)
}
func imagePPTNewAssetVersion(asset *model.Asset, resource *model.Resource, number int, note string, now time.Time) (model.AssetVersion, model.AssetRepresentation, ImagePPTAssetVersion) {
	version := model.AssetVersion{ID: newID(), AssetID: asset.ID, Version: number, Status: model.AssetVersionStatusConfirmed, DefinitionJSON: imagePPTEncode(imagePPTAssetDefinition{SchemaVersion: 1, ResourceID: resource.ID, Width: resource.Width, Height: resource.Height}), Note: strings.TrimSpace(note), CreatedAt: now, UpdatedAt: now}
	representation := model.AssetRepresentation{ID: newID(), AssetVersionID: version.ID, ResourceID: resource.ID, MediaType: "image", Role: "primary", MetadataJSON: "{}", CreatedAt: now}
	view := ImagePPTAssetVersion{ID: version.ID, Version: number, ResourceID: resource.ID, URL: resourceFileURL(resource.ID), Width: resource.Width, Height: resource.Height, Note: version.Note, CreatedAt: now}
	return version, representation, view
}

func (s *Service) CreateImagePPTAsset(userID, id string, req ImagePPTCreateAssetRequest) (*ImagePPTAssetCatalog, error) {
	req.Prompt = strings.TrimSpace(req.Prompt)
	if len(req.Prompt) > 6000 {
		return nil, BadAuthRequest("参考元素提示词最多 6000 字节")
	}
	if req.Kind != "" && req.Kind != "image" {
		return nil, BadAuthRequest("当前仅支持图片素材")
	}
	if err := imagePPTValidateAssetMetadata(&req.Title, &req.Category, &req.Note); err != nil {
		return nil, err
	}
	return s.mutateImagePPTAssetCatalog(userID, id, req.ExpectedCatalogRevision, func(repo *repository.Repository, catalog *ImagePPTAssetCatalog) error {
		if len(catalog.Assets) >= 256 {
			return QuotaExceeded("图片PPT素材数量已达到256个上限")
		}
		resource, err := imagePPTAssetResource(repo, userID, req.ResourceID)
		if err != nil {
			return err
		}
		now := time.Now().UTC()
		asset := model.Asset{ID: repository.ImagePPTAssetIDPrefix + newID(), UserID: userID, CreatedBy: userID, Kind: "image", Category: model.AssetCategoryMaterial, Status: model.AssetVersionStatusConfirmed, Title: req.Title, CreatedAt: now, UpdatedAt: now}
		version, representation, view := imagePPTNewAssetVersion(&asset, resource, 1, "", now)
		asset.PrimaryVersionID = version.ID
		asset.PayloadJSON = imagePPTAssetPayload(&asset, imagePPTAssetMetadata{SchemaVersion: 1, Category: req.Category, Note: req.Note, Prompt: req.Prompt}, []ImagePPTAssetVersion{view}, resource)
		if err := imagePPTAssetQuota(repo, userID, int64(len(asset.PayloadJSON)), true); err != nil {
			return err
		}
		return repo.CommitImagePPTAsset(&asset, &version, &representation, true)
	})
}
func (s *Service) UpdateImagePPTAsset(userID, id, assetID string, req ImagePPTUpdateAssetRequest) (*ImagePPTAssetCatalog, error) {
	return s.mutateImagePPTAssetCatalog(userID, id, req.ExpectedCatalogRevision, func(repo *repository.Repository, catalog *ImagePPTAssetCatalog) error {
		view, err := imagePPTAssetViewByID(catalog, assetID)
		if err != nil {
			return err
		}
		if req.Title == nil && req.Category == nil && req.Note == nil && req.Prompt == nil {
			return BadAuthRequest("未提供素材管理字段")
		}
		title, category, note := view.Title, view.Category, view.Note
		prompt := view.Prompt
		if req.Prompt != nil {
			prompt = strings.TrimSpace(*req.Prompt)
			if len(prompt) > 6000 {
				return BadAuthRequest("参考元素提示词最多 6000 字节")
			}
		}
		if req.Title != nil {
			title = *req.Title
		}
		if req.Category != nil {
			category = *req.Category
		}
		if req.Note != nil {
			note = *req.Note
		}
		if err := imagePPTValidateAssetMetadata(&title, &category, &note); err != nil {
			return err
		}
		asset, err := repo.AssetForUser(userID, assetID)
		if err != nil {
			return err
		}
		before := len(asset.PayloadJSON)
		asset.Title, asset.UpdatedAt = title, time.Now().UTC()
		asset.PayloadJSON = imagePPTAssetPayload(asset, imagePPTAssetMetadata{SchemaVersion: 1, Category: category, Note: note, Prompt: prompt}, view.Versions, nil)
		if err := imagePPTAssetQuota(repo, userID, int64(len(asset.PayloadJSON)-before), false); err != nil {
			return err
		}
		return repo.CommitImagePPTAsset(asset, nil, nil, false)
	})
}
func (s *Service) CreateImagePPTAssetVersion(userID, id, assetID string, req ImagePPTCreateAssetVersionRequest) (*ImagePPTAssetCatalog, error) {
	if len(req.Note) > 500 {
		return nil, BadAuthRequest("版本备注不超过500字节")
	}
	return s.mutateImagePPTAssetCatalog(userID, id, req.ExpectedCatalogRevision, func(repo *repository.Repository, catalog *ImagePPTAssetCatalog) error {
		view, err := imagePPTAssetViewByID(catalog, assetID)
		if err != nil {
			return err
		}
		if len(view.Versions) >= 256 {
			return QuotaExceeded("素材版本数量已达到256个上限")
		}
		resource, err := imagePPTAssetResource(repo, userID, req.ResourceID)
		if err != nil {
			return err
		}
		asset, err := repo.AssetForUser(userID, assetID)
		if err != nil {
			return err
		}
		meta, err := imagePPTAssetMetadataFor(asset)
		if err != nil {
			return err
		}
		before := len(asset.PayloadJSON)
		now := time.Now().UTC()
		version, representation, next := imagePPTNewAssetVersion(asset, resource, view.Versions[len(view.Versions)-1].Version+1, req.Note, now)
		asset.PrimaryVersionID, asset.UpdatedAt = version.ID, now
		asset.PayloadJSON = imagePPTAssetPayload(asset, meta, append(append([]ImagePPTAssetVersion{}, view.Versions...), next), resource)
		if err := imagePPTAssetQuota(repo, userID, int64(len(asset.PayloadJSON)-before), false); err != nil {
			return err
		}
		return repo.CommitImagePPTAsset(asset, &version, &representation, false)
	})
}

func imagePPTManagedAssetError(err error) error {
	if errors.Is(err, repository.ErrImagePPTAssetManaged) {
		return imagePPTError("image_ppt_asset_managed", repository.ErrImagePPTAssetManaged.Error())
	}
	return err
}
