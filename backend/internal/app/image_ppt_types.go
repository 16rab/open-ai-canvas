package app

import "time"

type ImagePPTPageDraft struct {
	ID                   string              `json:"id"`
	Title                string              `json:"title"`
	Content              string              `json:"content"`
	Conclusion           string              `json:"conclusion,omitempty"`
	StoryLink            string              `json:"storyLink,omitempty"`
	Notes                string              `json:"notes"`
	Description          string              `json:"description"`
	Style                string              `json:"style"`
	ReferenceResourceIDs []string            `json:"referenceResourceIds"`
	AssetRefs            []ImagePPTAssetRef  `json:"assetRefs,omitempty"`
	AssetNeeds           []ImagePPTAssetNeed `json:"assetNeeds,omitempty"`
	OriginalAssetID      string              `json:"originalAssetId,omitempty"`
	Evidence             string              `json:"evidence,omitempty"`
	SourceCitations      []ImagePPTCitation  `json:"sourceCitations,omitempty"`
}
type ImagePPTAssetNeed struct {
	Title  string `json:"title"`
	Prompt string `json:"prompt"`
}
type ImagePPTElementDraft struct {
	ID          string `json:"id"`
	Title       string `json:"title"`
	Description string `json:"description,omitempty"`
	Prompt      string `json:"prompt,omitempty"`
}
type ImagePPTPlan struct {
	Objective   string `json:"objective,omitempty"`
	CoreMessage string `json:"coreMessage,omitempty"`
}
type ImagePPTDraft struct {
	Title                string                   `json:"title"`
	AspectRatio          string                   `json:"aspectRatio"`
	Outline              string                   `json:"outline"`
	Style                string                   `json:"style"`
	ReferenceResourceIDs []string                 `json:"referenceResourceIds"`
	Pages                []ImagePPTPageDraft      `json:"pages"`
	ProjectAssets        []ImagePPTAssetRef       `json:"projectAssets,omitempty"`
	ElementDrafts        []ImagePPTElementDraft   `json:"elementDrafts,omitempty"`
	Terminology          string                   `json:"terminology,omitempty"`
	Plan                 *ImagePPTPlan            `json:"plan,omitempty"`
	SourceDocuments      []ImagePPTSourceDocument `json:"sourceDocuments,omitempty"`
}
type ImagePPTSourceDocument struct {
	ID                  string                   `json:"id"`
	Title               string                   `json:"title"`
	FileName            string                   `json:"fileName"`
	MimeType            string                   `json:"mimeType"`
	Text                string                   `json:"text"`
	ResourceID          string                   `json:"resourceId"`
	ExcludeFromPlanning bool                     `json:"excludeFromPlanning,omitempty"`
	PageLocations       []ImagePPTSourceLocation `json:"pageLocations,omitempty"`
}
type ImagePPTSourceLocation struct {
	Number int `json:"number"`
	Offset int `json:"offset"`
}
type ImagePPTCitation struct {
	DocumentID string `json:"documentId"`
	Location   int    `json:"location"`
}
type ImagePPTSaveRequest struct {
	ImagePPTDraft
	ExpectedRevision int64 `json:"expectedRevision"`
}
type ImagePPTRevisionRequest struct {
	ExpectedRevision int64 `json:"expectedRevision"`
}
type ImagePPTQuoteRequest struct {
	ExpectedRevision int64             `json:"expectedRevision"`
	PageID           string            `json:"pageId"`
	Purpose          string            `json:"purpose"`
	Task             CreateTaskRequest `json:"task"`
}
type ImagePPTGenerationRequest struct {
	QuoteID        string            `json:"quoteId"`
	IdempotencyKey string            `json:"idempotencyKey"`
	Task           CreateTaskRequest `json:"task"`
}
type ImagePPTAdoptRequest struct {
	ExpectedRevision int64  `json:"expectedRevision"`
	VersionID        string `json:"versionId"`
}
type ImagePPTRegionCandidateRequest struct {
	ExpectedRevision int64            `json:"expectedRevision"`
	BaseVersionID    string           `json:"baseVersionId"`
	EditedResourceID string           `json:"editedResourceId"`
	X                *int             `json:"x,omitempty"`
	Y                *int             `json:"y,omitempty"`
	Width            int              `json:"width,omitempty"`
	Height           int              `json:"height,omitempty"`
	Regions          []ImagePPTRegion `json:"regions,omitempty"`
}
type ImagePPTRegion struct {
	X      *int `json:"x"`
	Y      *int `json:"y"`
	Width  int  `json:"width"`
	Height int  `json:"height"`
}
type ImagePPTBatchAdoptRequest struct {
	ExpectedRevision int64                    `json:"expectedRevision"`
	Selections       []ImagePPTAdoptSelection `json:"selections"`
}
type ImagePPTAdoptSelection struct {
	PageID    string `json:"pageId"`
	VersionID string `json:"versionId"`
}
type ImagePPTExportRequest struct {
	ExpectedRevision int64                    `json:"expectedRevision"`
	PageIDs          []string                 `json:"pageIds"`
	AllowStale       bool                     `json:"allowStale"`
	AdoptedVersions  []ImagePPTExportAdoption `json:"adoptedVersions,omitempty"`
}
type ImagePPTExportAdoption struct {
	PageID     string `json:"pageId"`
	VersionID  string `json:"versionId"`
	ResourceID string `json:"resourceId"`
}
type ImagePPTExportIssue struct {
	PageID     string `json:"pageId"`
	PageNumber int    `json:"pageNumber"`
	IssueCode  string `json:"issueCode"`
	Blocking   bool   `json:"blocking"`
	Message    string `json:"message"`
}
type ImagePPTExportPreflight struct {
	ProjectID       string                   `json:"projectId"`
	Revision        int64                    `json:"revision"`
	PageIDs         []string                 `json:"pageIds"`
	AllowStale      bool                     `json:"allowStale"`
	CanExport       bool                     `json:"canExport"`
	AdoptedVersions []ImagePPTExportAdoption `json:"adoptedVersions"`
	Issues          []ImagePPTExportIssue    `json:"issues"`
}
type ImagePPTCanvasSource struct {
	CanvasID string `json:"canvasId"`
	NodeID   string `json:"nodeId"`
}

type ImagePPTCanvasCandidateRequest struct {
	ExpectedRevision  int64  `json:"expectedRevision"`
	CanvasID          string `json:"canvasId"`
	NodeID            string `json:"nodeId"`
	ResourceID        string `json:"resourceId"`
	ExpectedInputHash string `json:"expectedInputHash"`
}

type ImagePPTCanvasCandidateResult struct {
	Project   *ImagePPTProject `json:"project"`
	VersionID string           `json:"versionId"`
}

type ImagePPTVersion struct {
	CanvasSource *ImagePPTCanvasSource `json:"canvasSource,omitempty"`
	ID           string                `json:"id"`
	PageID       string                `json:"pageId"`
	GenerationID string                `json:"generationId"`
	TaskID       string                `json:"taskId"`
	ResourceID   string                `json:"resourceId"`
	URL          string                `json:"url"`
	Width        int                   `json:"width"`
	Height       int                   `json:"height"`
	InputHash    string                `json:"inputHash"`
	Stale        bool                  `json:"stale"`
	Adopted      bool                  `json:"adopted"`
	CreatedAt    time.Time             `json:"createdAt"`
}
type ImagePPTPage struct {
	ImagePPTPageDraft
	Revision         int64             `json:"revision"`
	InputHash        string            `json:"inputHash"`
	AdoptedVersionID string            `json:"adoptedVersionId"`
	Stale            bool              `json:"stale"`
	Versions         []ImagePPTVersion `json:"versions"`
}
type ImagePPTProject struct {
	ID                   string                   `json:"id"`
	Revision             int64                    `json:"revision"`
	Title                string                   `json:"title"`
	AspectRatio          string                   `json:"aspectRatio"`
	Outline              string                   `json:"outline"`
	Style                string                   `json:"style"`
	ReferenceResourceIDs []string                 `json:"referenceResourceIds"`
	Pages                []ImagePPTPage           `json:"pages"`
	ProjectAssets        []ImagePPTAssetRef       `json:"projectAssets,omitempty"`
	ElementDrafts        []ImagePPTElementDraft   `json:"elementDrafts,omitempty"`
	Terminology          string                   `json:"terminology,omitempty"`
	Plan                 *ImagePPTPlan            `json:"plan,omitempty"`
	SourceDocuments      []ImagePPTSourceDocument `json:"sourceDocuments,omitempty"`
	Generations          []ImagePPTGeneration     `json:"generations"`
	CreatedAt            time.Time                `json:"createdAt"`
	UpdatedAt            time.Time                `json:"updatedAt"`
}
type ImagePPTSummary struct {
	ID              string    `json:"id"`
	Title           string    `json:"title"`
	Revision        int64     `json:"revision"`
	AspectRatio     string    `json:"aspectRatio"`
	PageCount       int       `json:"pageCount"`
	CurrentAdopted  int       `json:"currentAdopted"`
	CoverResourceID string    `json:"coverResourceId"`
	CreatedAt       time.Time `json:"createdAt"`
	UpdatedAt       time.Time `json:"updatedAt"`
}
type ImagePPTQuote struct {
	ID                    string         `json:"id"`
	ProjectID             string         `json:"projectId"`
	PageID                string         `json:"pageId,omitempty"`
	Purpose               string         `json:"purpose"`
	Revision              int64          `json:"revision"`
	InputHash             string         `json:"inputHash"`
	Model                 string         `json:"model"`
	BillingMode           string         `json:"billingMode"`
	Quantity              int64          `json:"quantity"`
	AmountMicrocredits    int64          `json:"amountMicrocredits"`
	MaxChargeMicrocredits int64          `json:"maxChargeMicrocredits"`
	Estimated             bool           `json:"estimated"`
	ExpiresAt             time.Time      `json:"expiresAt"`
	Options               map[string]any `json:"options"`
}
type ImagePPTGeneration struct {
	ElementKey string    `json:"elementKey,omitempty"`
	ResourceID string    `json:"resourceId,omitempty"`
	ID         string    `json:"id"`
	TaskID     string    `json:"taskId"`
	PageID     string    `json:"pageId"`
	Purpose    string    `json:"purpose"`
	Status     string    `json:"status"`
	Progress   int       `json:"progress"`
	Stage      string    `json:"stage"`
	Error      string    `json:"error"`
	Revision   int64     `json:"revision"`
	InputHash  string    `json:"inputHash"`
	VersionIDs []string  `json:"versionIds"`
	Proposal   string    `json:"proposal"`
	CreatedAt  time.Time `json:"createdAt"`
	UpdatedAt  time.Time `json:"updatedAt"`
}
type ImagePPTExportPage struct {
	PageID     string `json:"pageId"`
	VersionID  string `json:"versionId"`
	ResourceID string `json:"resourceId"`
	Title      string `json:"title"`
	Notes      string `json:"notes"`
	Order      int    `json:"order"`
	Width      int    `json:"width"`
	Height     int    `json:"height"`
	URL        string `json:"url"`
}
type ImagePPTExportManifest struct {
	ID          string               `json:"id"`
	ProjectID   string               `json:"projectId"`
	Revision    int64                `json:"revision"`
	Title       string               `json:"title"`
	AspectRatio string               `json:"aspectRatio"`
	CreatedAt   time.Time            `json:"createdAt"`
	Pages       []ImagePPTExportPage `json:"pages"`
}
