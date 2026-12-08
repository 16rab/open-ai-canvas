package app

import "time"

// Asset references pin immutable inputs, independently of whole-page output versions.
type ImagePPTAssetRef struct {
	AssetID   string `json:"assetId"`
	VersionID string `json:"versionId"`
	Usage     string `json:"usage,omitempty"`
}

type ImagePPTAssetVersion struct {
	ID         string    `json:"id"`
	Version    int       `json:"version"`
	ResourceID string    `json:"resourceId"`
	URL        string    `json:"url"`
	Width      int       `json:"width"`
	Height     int       `json:"height"`
	Note       string    `json:"note"`
	CreatedAt  time.Time `json:"createdAt"`
}

type ImagePPTAssetUsage struct {
	PageID     string `json:"pageId"`
	PageNumber int    `json:"pageNumber"`
	VersionID  string `json:"versionId"`
}

type ImagePPTAsset struct {
	Prompt          string                 `json:"prompt,omitempty"`
	ID              string                 `json:"id"`
	Title           string                 `json:"title"`
	Kind            string                 `json:"kind"`
	Category        string                 `json:"category"`
	Note            string                 `json:"note"`
	LatestVersionID string                 `json:"latestVersionId"`
	Versions        []ImagePPTAssetVersion `json:"versions"`
	Usages          []ImagePPTAssetUsage   `json:"usages"`
	CreatedAt       time.Time              `json:"createdAt"`
	UpdatedAt       time.Time              `json:"updatedAt"`
}

type ImagePPTAssetCatalog struct {
	ProjectID       string          `json:"projectId"`
	Revision        int64           `json:"revision"`
	CatalogRevision string          `json:"catalogRevision"`
	Assets          []ImagePPTAsset `json:"assets"`
}

type ImagePPTCreateAssetRequest struct {
	Prompt                  string `json:"prompt,omitempty"`
	ExpectedCatalogRevision string `json:"expectedCatalogRevision"`
	Title                   string `json:"title"`
	Kind                    string `json:"kind"`
	Category                string `json:"category"`
	Note                    string `json:"note"`
	ResourceID              string `json:"resourceId"`
}

type ImagePPTUpdateAssetRequest struct {
	Prompt                  *string `json:"prompt,omitempty"`
	ExpectedCatalogRevision string  `json:"expectedCatalogRevision"`
	Title                   *string `json:"title"`
	Category                *string `json:"category"`
	Note                    *string `json:"note"`
}

type ImagePPTCreateAssetVersionRequest struct {
	ExpectedCatalogRevision string `json:"expectedCatalogRevision"`
	ResourceID              string `json:"resourceId"`
	Note                    string `json:"note"`
}

type ImagePPTAssetApplyRequest struct {
	ExpectedRevision int64    `json:"expectedRevision"`
	VersionID        string   `json:"versionId"`
	PageIDs          []string `json:"pageIds"`
	Mode             string   `json:"mode"`
}

type ImagePPTAssetImpactPage struct {
	PageID           string `json:"pageId"`
	PageNumber       int    `json:"pageNumber"`
	CurrentVersionID string `json:"currentVersionId"`
	TargetVersionID  string `json:"targetVersionId"`
	Status           string `json:"status"`
	WillBeStale      bool   `json:"willBeStale"`
}

type ImagePPTAssetImpact struct {
	ProjectID      string                    `json:"projectId"`
	Revision       int64                     `json:"revision"`
	AssetID        string                    `json:"assetId"`
	VersionID      string                    `json:"versionId"`
	Mode           string                    `json:"mode"`
	PageIDs        []string                  `json:"pageIds"`
	ChangedPageIDs []string                  `json:"changedPageIds"`
	Pages          []ImagePPTAssetImpactPage `json:"pages"`
}

type ImagePPTAssetApplyResult struct {
	Project *ImagePPTProject     `json:"project"`
	Impact  *ImagePPTAssetImpact `json:"impact"`
}
