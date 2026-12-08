package model

import "time"

type ImagePPTCreationDraft struct {
	ID        string    `gorm:"primaryKey;size:36;index:idx_image_ppt_drafts_owner_updated,priority:3"`
	UserID    string    `gorm:"size:36;not null;index:idx_image_ppt_drafts_owner_updated,priority:1"`
	Title     string    `gorm:"size:240;not null"`
	Revision  int64     `gorm:"not null"`
	StateJSON string    `gorm:"type:text;not null"`
	UpdatedAt time.Time `gorm:"not null;index:idx_image_ppt_drafts_owner_updated,priority:2,sort:desc"`
}
