package repository

import (
	"encoding/json"
	"errors"
	"reflect"
	"strings"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"yingce/backend/internal/model"
)

// Reserved IDs keep generic library sync/deletion from rewriting managed versions.
const ImagePPTAssetIDPrefix = "image-ppt-asset:"

var ErrImagePPTAssetManaged = errors.New("图片PPT素材受版本管理，请在演示文稿素材目录中编辑")

func IsImagePPTAssetID(id string) bool { return strings.HasPrefix(id, ImagePPTAssetIDPrefix) }

// Called inside the owned PPT transaction. Every catalog writer takes the same
// owner row lock, so catalogs shared by different PPT projects have one CAS order.
func (r *Repository) LockImagePPTAssetCatalog(userID string, write bool) error {
	if write {
		result := r.db.Model(&model.User{}).Where("id = ?", userID).UpdateColumn("id", gorm.Expr("id"))
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return gorm.ErrRecordNotFound
		}
		return nil
	}
	query := r.db.Select("id").Where("id = ?", userID)
	if r.Dialect() == "postgres" {
		query = query.Clauses(clause.Locking{Strength: "SHARE"})
	}
	var owner model.User
	return query.First(&owner).Error
}

func (r *Repository) ImagePPTAssetRecords(userID string) ([]model.Asset, []model.AssetVersion, []model.AssetRepresentation, error) {
	assets := []model.Asset{}
	versions := []model.AssetVersion{}
	representations := []model.AssetRepresentation{}
	if err := r.db.Where("user_id = ? AND id LIKE ?", userID, ImagePPTAssetIDPrefix+"%").Order("id").Find(&assets).Error; err != nil {
		return nil, nil, nil, err
	}
	if len(assets) == 0 {
		return assets, versions, representations, nil
	}
	ids := make([]string, 0, len(assets))
	for _, asset := range assets {
		ids = append(ids, asset.ID)
	}
	if err := r.db.Where("asset_id IN ?", ids).Order("asset_id, version").Find(&versions).Error; err != nil {
		return nil, nil, nil, err
	}
	versionIDs := make([]string, 0, len(versions))
	for _, version := range versions {
		versionIDs = append(versionIDs, version.ID)
	}
	if len(versionIDs) > 0 {
		if err := r.db.Where("asset_version_id IN ?", versionIDs).Order("asset_version_id, role, id").Find(&representations).Error; err != nil {
			return nil, nil, nil, err
		}
	}
	return assets, versions, representations, nil
}

// Metadata may change; immutable versions and representations are insert-only.
// The resource lock is shared with all physical deletion paths.
func (r *Repository) CommitImagePPTAsset(asset *model.Asset, version *model.AssetVersion, representation *model.AssetRepresentation, creating bool) error {
	if !IsImagePPTAssetID(asset.ID) || asset.UserID == "" {
		return ErrImagePPTAssetManaged
	}
	if version != nil {
		if representation == nil || version.AssetID != asset.ID || representation.AssetVersionID != version.ID || representation.ResourceID == "" {
			return ErrImagePPTAssetManaged
		}
		query := r.db.Select("id").Where("id = ? AND user_id = ? AND status = ? AND kind = ?", representation.ResourceID, asset.UserID, "ready", "image")
		if r.Dialect() == "postgres" {
			query = query.Clauses(clause.Locking{Strength: "UPDATE"})
		}
		var resource model.Resource
		if err := query.First(&resource).Error; err != nil {
			return err
		}
	}
	if creating {
		if err := r.db.Create(asset).Error; err != nil {
			return err
		}
	} else {
		result := r.db.Model(&model.Asset{}).Where("id = ? AND user_id = ?", asset.ID, asset.UserID).Updates(map[string]any{"title": asset.Title, "primary_version_id": asset.PrimaryVersionID, "payload_json": asset.PayloadJSON, "updated_at": asset.UpdatedAt})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return gorm.ErrRecordNotFound
		}
	}
	if version != nil {
		if err := r.db.Create(version).Error; err != nil {
			return err
		}
		// NULL task_id keeps the generic (task_id, role) unique index compatible
		// without inventing a generation task for an uploaded immutable input.
		return r.db.Omit("TaskID").Create(representation).Error
	}
	return nil
}

// Include unused material versions: catalog ownership itself retains their bytes,
// even when no current PPT page references a version or its source deck is gone.
func (r *Repository) ImagePPTAssetResourceReferences(userID string, ids []string) ([]ResourceDirectReference, error) {
	result := []ResourceDirectReference{}
	if len(ids) == 0 || !r.db.Migrator().HasTable(&model.Asset{}) || !r.db.Migrator().HasTable(&model.AssetVersion{}) || !r.db.Migrator().HasTable(&model.AssetRepresentation{}) {
		return result, nil
	}
	var rows []struct {
		AssetID    string
		Title      string
		ResourceID string
	}
	query := r.db.Table("asset_representations AS representation").Select("DISTINCT asset.id AS asset_id, asset.title, representation.resource_id").Joins("JOIN asset_versions AS version ON version.id = representation.asset_version_id").Joins("JOIN assets AS asset ON asset.id = version.asset_id").Where("asset.id LIKE ? AND representation.resource_id IN ?", ImagePPTAssetIDPrefix+"%", ids)
	if userID != "" {
		query = query.Where("asset.user_id = ?", userID)
	}
	if err := query.Scan(&rows).Error; err != nil {
		return nil, err
	}
	for _, row := range rows {
		result = append(result, ResourceDirectReference{Kind: "图片演示文稿素材", ID: row.AssetID, Title: row.Title, ResourceID: row.ResourceID})
	}
	return result, nil
}

// Old clients replace only their ordinary assets. Omitted managed catalog rows
// survive unchanged; an explicit attempt to rewrite them fails atomically.
func (r *Repository) MergeImagePPTManagedAssets(userID string, incoming []model.Asset) ([]model.Asset, error) {
	var managed []model.Asset
	if err := r.db.Where("user_id = ? AND id LIKE ?", userID, ImagePPTAssetIDPrefix+"%").Order("id").Find(&managed).Error; err != nil {
		return nil, err
	}
	byID := map[string]model.Asset{}
	for _, asset := range managed {
		byID[asset.ID] = asset
	}
	result := make([]model.Asset, 0, len(incoming)+len(managed))
	for _, asset := range incoming {
		if !IsImagePPTAssetID(asset.ID) {
			result = append(result, asset)
			continue
		}
		existing, ok := byID[asset.ID]
		if !ok || asset.UserID != userID {
			return nil, ErrImagePPTAssetManaged
		}
		var before, after any
		if json.Unmarshal([]byte(existing.PayloadJSON), &before) != nil || json.Unmarshal([]byte(asset.PayloadJSON), &after) != nil || !reflect.DeepEqual(before, after) {
			return nil, ErrImagePPTAssetManaged
		}
	}
	return append(result, managed...), nil
}
