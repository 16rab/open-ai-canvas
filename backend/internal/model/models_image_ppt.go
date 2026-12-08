package model

import "time"

// Image PPT documents are independent of canvases. The JSON schema is owned by
// the image-ppt service; generations and immutable image versions live separately.
type ImagePPTProject struct {
	ID           string `gorm:"primaryKey;size:36"`
	UserID       string `gorm:"size:36;index"`
	Title        string `gorm:"size:240"`
	Revision     int64
	DocumentJSON string `gorm:"type:text"`
	CreatedAt    time.Time
	UpdatedAt    time.Time
}

type ImagePPTQuote struct {
	ID                    string `gorm:"primaryKey;size:36"`
	UserID                string `gorm:"size:36;index"`
	ProjectID             string `gorm:"size:36;index"`
	PageID                string `gorm:"size:80"`
	Purpose               string `gorm:"size:24"`
	Revision              int64
	InputHash             string `gorm:"size:64"`
	RequestHash           string `gorm:"size:64"`
	PriceSignature        string `gorm:"size:64"`
	PublicJSON            string `gorm:"type:text"`
	MaxChargeMicrocredits int64
	GenerationID          string    `gorm:"size:36"`
	ExpiresAt             time.Time `gorm:"index"`
	CreatedAt             time.Time
}

type ImagePPTGeneration struct {
	ID             string `gorm:"primaryKey;size:36"`
	UserID         string `gorm:"size:36;index;uniqueIndex:idx_image_ppt_idempotency,priority:1"`
	ProjectID      string `gorm:"size:36;index;uniqueIndex:idx_image_ppt_idempotency,priority:2"`
	IdempotencyKey string `gorm:"size:160;uniqueIndex:idx_image_ppt_idempotency,priority:3"`
	QuoteID        string `gorm:"size:36;uniqueIndex"`
	TaskID         string `gorm:"size:36;uniqueIndex"`
	PageID         string `gorm:"size:80"`
	Purpose        string `gorm:"size:24"`
	Revision       int64
	InputHash      string `gorm:"size:64"`
	RequestHash    string `gorm:"size:64"`
	SnapshotJSON   string `gorm:"type:text"`
	CreatedAt      time.Time
}

// Insert-only until the containing project is explicitly deleted.
type ImagePPTVersion struct {
	ID              string `gorm:"primaryKey;size:36"`
	UserID          string `gorm:"size:36;index"`
	ProjectID       string `gorm:"size:36;index"`
	PageID          string `gorm:"size:80"`
	GenerationID    string `gorm:"size:36;uniqueIndex:idx_image_ppt_generation_resource,priority:1,where:generation_id <> ''"`
	TaskID          string `gorm:"size:36;index"`
	ResourceID      string `gorm:"size:36;uniqueIndex:idx_image_ppt_generation_resource,priority:2,where:generation_id <> ''"`
	SourceVersionID string `gorm:"size:36"`
	SourceCanvasID  string `gorm:"size:80"`
	SourceNodeID    string `gorm:"size:160"`
	InputHash       string `gorm:"size:64"`
	Width           int
	Height          int
	CreatedAt       time.Time
}

type ImagePPTResourceRef struct {
	ProjectID  string    `gorm:"primaryKey;size:36"`
	Scope      string    `gorm:"primaryKey;size:160"`
	ResourceID string    `gorm:"primaryKey;size:36;index"`
	UserID     string    `gorm:"size:36;index"`
	Resource   *Resource `gorm:"foreignKey:ResourceID;references:ID;constraint:OnDelete:RESTRICT"`
}

type ImagePPTExportSnapshot struct {
	ID           string `gorm:"primaryKey;size:36"`
	UserID       string `gorm:"size:36;index"`
	ProjectID    string `gorm:"size:36;index"`
	Revision     int64
	ManifestJSON string `gorm:"type:text"`
	CreatedAt    time.Time
}
