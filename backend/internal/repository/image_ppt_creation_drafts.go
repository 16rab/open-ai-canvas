package repository

import (
	"errors"

	"gorm.io/gorm"
	"gorm.io/gorm/logger"
	"yingce/backend/internal/model"
)

var (
	ErrImagePPTCreationDraftLimit    = errors.New("image PPT creation draft limit reached")
	ErrImagePPTCreationDraftRevision = errors.New("image PPT creation draft revision conflict")
)

func (r *Repository) ListImagePPTCreationDrafts(userID string, limit int) ([]model.ImagePPTCreationDraft, error) {
	rows := []model.ImagePPTCreationDraft{}
	err := r.db.Select("id", "title", "revision", "updated_at").Where("user_id = ?", userID).
		Order("updated_at DESC, id").Limit(limit).Find(&rows).Error
	return rows, err
}

func (r *Repository) ImagePPTCreationDraft(userID, id string) (model.ImagePPTCreationDraft, error) {
	var row model.ImagePPTCreationDraft
	err := r.db.First(&row, "user_id = ? AND id = ?", userID, id).Error
	return row, err
}

func (r *Repository) CreateImagePPTCreationDraft(row *model.ImagePPTCreationDraft, limit int) error {
	return r.db.Transaction(func(tx *gorm.DB) error {
		// Write first to serialize quota checks on SQLite and lock this account on PostgreSQL.
		locked := tx.Model(&model.User{}).Where("id = ?", row.UserID).UpdateColumn("id", gorm.Expr("id"))
		if locked.Error != nil {
			return locked.Error
		}
		if locked.RowsAffected != 1 {
			return gorm.ErrRecordNotFound
		}
		var count int64
		if err := tx.Model(&model.ImagePPTCreationDraft{}).Where("user_id = ?", row.UserID).Count(&count).Error; err != nil {
			return err
		}
		if count >= int64(limit) {
			return ErrImagePPTCreationDraftLimit
		}
		// Drafts can contain confidential originals; do not interpolate them in SQL logs.
		return tx.Session(&gorm.Session{Logger: logger.Discard}).Create(row).Error
	})
}

func (r *Repository) UpdateImagePPTCreationDraft(row model.ImagePPTCreationDraft, expectedRevision int64) (model.ImagePPTCreationDraft, error) {
	err := r.db.Transaction(func(tx *gorm.DB) error {
		owned := tx.Model(&model.ImagePPTCreationDraft{}).Where("user_id = ? AND id = ?", row.UserID, row.ID)
		updated := owned.Session(&gorm.Session{Logger: logger.Discard}).Where("revision = ?", expectedRevision).Updates(map[string]any{
			"title": row.Title, "state_json": row.StateJSON, "revision": gorm.Expr("revision + 1"),
		})
		if err := classifyImagePPTCreationDraftMutation(owned, updated); err != nil {
			return err
		}
		return owned.First(&row).Error
	})
	return row, err
}

func (r *Repository) DeleteImagePPTCreationDraft(userID, id string, expectedRevision int64) error {
	return r.db.Transaction(func(tx *gorm.DB) error {
		owned := tx.Model(&model.ImagePPTCreationDraft{}).Where("user_id = ? AND id = ?", userID, id)
		deleted := owned.Session(&gorm.Session{}).Where("revision = ?", expectedRevision).Delete(&model.ImagePPTCreationDraft{})
		return classifyImagePPTCreationDraftMutation(owned, deleted)
	})
}

func classifyImagePPTCreationDraftMutation(owned, result *gorm.DB) error {
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 0 {
		return nil
	}
	var row model.ImagePPTCreationDraft
	if err := owned.Select("id").Take(&row).Error; err != nil {
		return err
	}
	return ErrImagePPTCreationDraftRevision
}
