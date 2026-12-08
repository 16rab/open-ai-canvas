package app

import (
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
	"yingce/backend/internal/platform"
	"yingce/backend/internal/repository"
)

const (
	imagePPTRegionPurpose   = "region_image"
	imagePPTRegionOperation = "image_ppt_" + imagePPTRegionPurpose
	imagePPTRegionBaseKey   = "imagePPTRegionBaseVersionId"
)

func imagePPTElementPurpose(purpose string) bool {
	return purpose == "element_prompt" || purpose == "element_image"
}

func imagePPTImagePurpose(purpose string) bool {
	return purpose == "image" || purpose == "element_image" || purpose == imagePPTRegionPurpose
}

func imagePPTGenerationAspect(purpose, projectAspect string) string {
	if purpose == "element_image" {
		return "1:1"
	}
	return projectAspect
}

func imagePPTSingleImage(input map[string]any, aspectRatio string) error {
	config, _ := input["config"].(map[string]any)
	params, _ := config["imageParameters"].(map[string]any)
	capabilities, _ := input["capabilityOptions"].(map[string]any)
	for _, options := range []map[string]any{config, params, capabilities} {
		for _, key := range []string{"count", "n", "num_images"} {
			if v, ok := options[key]; ok && stringValue(v) != "1" {
				return BadAuthRequest("每次页面生成只允许一张图片")
			}
		}
		if aspect := stringValue(options["aspectRatio"]); aspect != "" && normalizeDeclaredImageRatio(aspect) != aspectRatio {
			return BadAuthRequest("模型图片比例必须与项目画幅 " + aspectRatio + " 一致")
		}
	}
	return nil
}

// The route may materialize the aspect ratio as a declared pixel preset. Validate that
// exact declaration rather than accepting the browser's aspect-ratio hint.
func imagePPTResolvedImageSize(config providerConfig, profile *ImageCapabilityConfig, aspectRatio string) error {
	ratio := normalizeDeclaredImageRatio(config.Size)
	if declared := imageSizeRatioForDeclaredPreset(profile, config.Size, firstNonEmpty(config.ImageResolution, config.Quality)); declared != "" {
		ratio = normalizeDeclaredImageRatio(declared)
	}
	if ratio != aspectRatio {
		return BadAuthRequest("演示文稿模型必须明确支持并选择 " + aspectRatio + " 图片尺寸")
	}
	return nil
}

func imagePPTSafeOptions(value any) (map[string]any, error) {
	options, ok := value.(map[string]any)
	if !ok || len(options) > 64 {
		return nil, BadAuthRequest("模型能力参数无效")
	}
	safe := map[string]any{}
	for key, value := range options {
		if len(key) > 80 {
			return nil, BadAuthRequest("模型能力参数无效")
		}
		switch value.(type) {
		case nil, string, bool, float64:
			safe[key] = value
		default:
			return nil, BadAuthRequest("模型能力参数只接受简单值")
		}
	}
	if err := validateCreationJSON(safe); err != nil {
		return nil, err
	}
	return safe, nil
}

// Whitelist selectors/options, never credentials, endpoints, arbitrary protocol
// requests, workflow fields or canvas operations. Persisting a draft cannot leak
// provider config; quote and generation snapshots use only this safe request.
func (s *Service) imagePPTSafeTask(userID, projectID, purpose, aspectRatio string, raw CreateTaskRequest) (CreateTaskRequest, []string, error) {
	encoded, err := json.Marshal(raw)
	if err != nil {
		return raw, nil, err
	}
	var req CreateTaskRequest
	if err = json.Unmarshal(encoded, &req); err != nil {
		return req, nil, err
	}
	expectedType := "canvas_text"
	mode := "text"
	if imagePPTImagePurpose(purpose) {
		expectedType = "canvas_image"
		mode = "image"
	}
	if req.Type != expectedType {
		return req, nil, BadAuthRequest("任务类型与演示文稿用途不匹配")
	}
	if req.ProjectID != "" && req.ProjectID != projectID {
		return req, nil, BadAuthRequest("任务项目与演示文稿不匹配")
	}
	if len(encoded) > 512<<10 {
		return req, nil, BadAuthRequest("生成参数过大")
	}
	if taskInputUsesWorkflowProvider(req.Input) || isTextReplayTaskRequest(req.Input) {
		return req, nil, BadAuthRequest("演示文稿暂不支持工作流或文本回放报价")
	}
	config, _ := req.Input["config"].(map[string]any)
	if req.LogicalModelID == "" && strings.TrimSpace(stringValue(config["channelId"])) == "" {
		return req, nil, BadAuthRequest("演示文稿暂只支持后端受管模型报价，请选择系统模型")
	}
	safeConfig := map[string]any{}
	for _, key := range []string{"channelId", "channelModelKey", "providerModelKey", "model", "priceTierId", "apiFormat", "interfaceType", "size", "quality", "imageResolution", "imageParameters", "transparentBackground", "count", "systemPrompt"} {
		if value, ok := config[key]; ok {
			safeConfig[key] = value
		}
	}
	if rawParams, ok := safeConfig["imageParameters"]; ok {
		params, err := imagePPTSafeOptions(rawParams)
		if err != nil {
			return req, nil, err
		}
		safeConfig["imageParameters"] = params
	}
	inputPrompt := strings.TrimSpace(stringValue(req.Input["prompt"]))
	req.Prompt = strings.TrimSpace(req.Prompt)
	if req.Prompt == "" {
		req.Prompt = inputPrompt
	}
	if req.Prompt == "" || (inputPrompt != "" && inputPrompt != req.Prompt) {
		return req, nil, BadAuthRequest("实际提示词与任务提示词必须一致")
	}
	input := map[string]any{"mode": mode, "prompt": req.Prompt, "config": safeConfig}
	if imagePPTElementPurpose(purpose) {
		key := stringValue(req.Input["imagePPTElementKey"])
		if len(key) == 0 || len(key) > 100 {
			return req, nil, BadAuthRequest("参考元素标识无效")
		}
		input["imagePPTElementKey"] = key
	}
	if purpose == imagePPTRegionPurpose {
		input[imagePPTRegionBaseKey] = req.Input[imagePPTRegionBaseKey]
	}
	if rawOptions, ok := req.Input["capabilityOptions"]; ok {
		options, err := imagePPTSafeOptions(rawOptions)
		if err != nil {
			return req, nil, err
		}
		input["capabilityOptions"] = options
	}
	if mode == "image" {
		if err := imagePPTSingleImage(input, aspectRatio); err != nil {
			return req, nil, err
		}
	}
	if options, ok := req.Input["textOptions"].(map[string]any); ok && mode == "text" {
		safe := map[string]any{}
		for _, key := range []string{"thinkingLevel", "maxOutputTokens", "stream"} {
			if v, ok := options[key]; ok {
				safe[key] = v
			}
		}
		input["textOptions"] = safe
	}
	refs := []string{}
	media := []any{}
	if list, exists := req.Input["referenceImages"]; exists {
		items, ok := list.([]any)
		if !ok || len(items) > 32 {
			return req, nil, BadAuthRequest("参考图片格式无效或数量过多")
		}
		for _, rawRef := range items {
			ref, ok := rawRef.(map[string]any)
			if !ok {
				return req, nil, BadAuthRequest("参考图片格式无效")
			}
			key := stringValue(ref["storageKey"])
			if !strings.HasPrefix(key, "resource:") {
				return req, nil, BadAuthRequest("请先上传参考图片到当前账号资源库")
			}
			id := strings.TrimPrefix(key, "resource:")
			resource, err := s.repo.ResourceForUser(userID, id)
			if err != nil {
				return req, nil, imagePPTMapError(err)
			}
			if resource.Status != "ready" || resource.Kind != "image" {
				return req, nil, BadAuthRequest("参考图片尚未就绪")
			}
			refs = append(refs, id)
			media = append(media, map[string]any{"id": id, "name": id, "type": "image", "storageKey": "resource:" + id, "mimeType": resource.MimeType, "bytes": resource.Size, "width": resource.Width, "height": resource.Height})
		}
	}
	input["referenceImages"] = media
	req.ProjectID = projectID
	req.Operation = "image_ppt_" + purpose
	if imagePPTImagePurpose(purpose) {
		req.workbenchKind = model.WorkbenchKindImage
	}
	req.Provider = "managed"
	req.Input = input
	req.MaxChargeMicrocredits = nil
	req.IdempotencyKey = ""
	req.TraceID = ""
	req.RequestID = ""
	if err := validateCreationJSON(req); err != nil {
		return req, nil, err
	}
	return req, refs, nil
}

func (s *Service) prepareImagePPTTask(userID string, req CreateTaskRequest, aspectRatio string, holdsStorage bool) (*model.Task, *model.BillingOrder, string, error) {
	if req.Type == "canvas_image" {
		if err := s.RequireFeature(FeatureImageWorkbench); err != nil {
			return nil, nil, "", err
		}
	}
	prepared := &creationTaskPreparation{}
	req.creationPrepare = prepared
	req.callerHoldsStorageMu = holdsStorage
	task, err := s.CreateTask(userID, req)
	if err != nil {
		return nil, nil, "", err
	}
	var resolved map[string]any
	if err = json.Unmarshal([]byte(task.InputJSON), &resolved); err != nil {
		return nil, nil, "", err
	}
	config, _ := resolved["config"].(map[string]any)
	if req.Type == "canvas_image" {
		if err := imagePPTSingleImage(resolved, aspectRatio); err != nil {
			return nil, nil, "", err
		}
	}
	if _, err = s.repo.SystemChannel(stringValue(config["channelId"])); err != nil {
		return nil, nil, "", BadAuthRequest("演示文稿暂不支持自定义渠道报价")
	}
	if req.Type == "canvas_image" {
		var typed canvasGenerationInput
		if err := json.Unmarshal([]byte(task.InputJSON), &typed); err != nil {
			return nil, nil, "", err
		}
		selected, err := s.repo.ChannelModelByKey(typed.Config.ChannelID, providerChannelModelKey(typed.Config))
		if err != nil {
			return nil, nil, "", err
		}
		profile, err := normalizedChannelModelCapability(selected, s.protocolRegistry())
		if err != nil {
			return nil, nil, "", err
		}
		if profile == nil || profile.Image == nil {
			return nil, nil, "", BadAuthRequest("当前模型未声明图片能力")
		}
		if err := imagePPTResolvedImageSize(typed.Config, profile.Image, aspectRatio); err != nil {
			return nil, nil, "", err
		}
	}
	// This read captures immutable model/protocol/price versions, with no upstream I/O.
	signature, err := s.repo.CreationPriceSignature(task, stringValue(config["channelId"]), stringValue(config["model"]))
	if err != nil {
		return nil, nil, "", err
	}
	if order := prepared.Order; order != nil {
		if order.AmountMicrocredits < 0 || order.AmountMicrocredits > 9007199254740991 {
			return nil, nil, "", BadAuthRequest("模型价格无效")
		}
		switch order.BillingMode {
		case "fixed_request", "token", "image_usage":
		default:
			return nil, nil, "", BadAuthRequest("当前模型计费方式尚不支持演示文稿报价")
		}
	}
	return task, prepared.Order, imagePPTHash(struct {
		Signature string
		Input     string
		Binding   string
	}{signature, task.InputJSON, task.ProtocolBindingJSON}), nil
}
func imagePPTCurrentSignature(repo *repository.Repository, task *model.Task) (string, error) {
	var input map[string]any
	if err := json.Unmarshal([]byte(task.InputJSON), &input); err != nil {
		return "", err
	}
	config, _ := input["config"].(map[string]any)
	signature, err := repo.CreationPriceSignature(task, stringValue(config["channelId"]), stringValue(config["model"]))
	if err != nil {
		return "", err
	}
	return imagePPTHash(struct {
		Signature string
		Input     string
		Binding   string
	}{signature, task.InputJSON, task.ProtocolBindingJSON}), nil
}

func imagePPTPinGenerationReferences(repo *repository.Repository, userID, projectID string, doc imagePPTDocument, pageID, purpose string, raw CreateTaskRequest, existing *model.ImagePPTGeneration) (CreateTaskRequest, error) {
	switch purpose {
	case "review":
		return imagePPTPinReview(repo, userID, projectID, doc, pageID, raw, existing)
	case imagePPTRegionPurpose:
		return imagePPTPinRegion(repo, userID, projectID, doc, pageID, raw, existing)
	default:
		return imagePPTPinTaskReferences(repo, userID, doc, pageID, purpose, raw)
	}
}

func imagePPTPinRegion(repo *repository.Repository, userID, projectID string, doc imagePPTDocument, pageID string, raw CreateTaskRequest, existing *model.ImagePPTGeneration) (CreateTaskRequest, error) {
	baseID, _ := raw.Input[imagePPTRegionBaseKey].(string)
	if baseID == "" || len(baseID) > 80 {
		return raw, BadAuthRequest("须指定当前采用图版本")
	}
	var references any
	if existing != nil {
		// A repeated start uses the original adoption, even after the page has changed.
		var snapshot struct {
			Task CreateTaskRequest `json:"task"`
		}
		if err := json.Unmarshal([]byte(existing.SnapshotJSON), &snapshot); err != nil {
			return raw, err
		}
		if savedBaseID, _ := snapshot.Task.Input[imagePPTRegionBaseKey].(string); baseID != savedBaseID {
			return raw, imagePPTError("image_ppt_idempotency_conflict", "幂等键已用于其他生成参数")
		}
		references = snapshot.Task.Input["referenceImages"]
	} else {
		state := doc.States[pageID]
		if state.AdoptedVersionID != baseID {
			return raw, imagePPTError("image_ppt_region_base_changed", "当前采用图已变更，请重新选择局部范围")
		}
		base, err := imagePPTAdoptionCandidate(repo, userID, projectID, pageID, baseID, state.InputHash)
		if err != nil {
			return raw, err
		}
		references = []any{map[string]any{"storageKey": "resource:" + base.ResourceID}}
	}
	input := make(map[string]any, len(raw.Input)+1)
	for key, value := range raw.Input {
		input[key] = value
	}
	input["referenceImages"] = references
	raw.Input = input
	return raw, nil
}

func (s *Service) QuoteImagePPTGeneration(userID, id string, req ImagePPTQuoteRequest) (*ImagePPTQuote, error) {
	// Ownership and the saved revision are checked before preparation and again at commit.
	row, err := s.repo.ImagePPTProject(userID, id)
	if err != nil {
		return nil, imagePPTMapError(err)
	}
	if err := imagePPTRevision(row, req.ExpectedRevision); err != nil {
		return nil, err
	}
	doc, err := imagePPTDoc(row)
	if err != nil {
		return nil, err
	}
	if _, err := imagePPTInputHash(doc, req.PageID, req.Purpose); err != nil {
		return nil, err
	}
	if imagePPTElementPurpose(req.Purpose) && !imagePPTElementPromptTarget(doc, req.PageID, stringValue(req.Task.Input["imagePPTElementKey"])) {
		return nil, BadAuthRequest("所选参考元素不在当前文稿中")
	}
	pinned, err := imagePPTPinGenerationReferences(s.repo, userID, id, doc, req.PageID, req.Purpose, req.Task, nil)
	if err != nil {
		return nil, err
	}
	aspect := imagePPTGenerationAspect(req.Purpose, doc.AspectRatio)
	safe, refs, err := s.imagePPTSafeTask(userID, id, req.Purpose, aspect, pinned)
	if err != nil {
		return nil, err
	}
	// CreateTask preparation reads local routing/billing configuration only. It must
	// not run inside our transaction or it could need another SQLite connection.
	task, order, signature, err := s.prepareImagePPTTask(userID, safe, aspect, false)
	if err != nil {
		return nil, err
	}
	var out *ImagePPTQuote
	s.storageMu.Lock()
	err = s.repo.MutateImagePPT(userID, id, func(row *model.ImagePPTProject, repo *repository.Repository) error {
		if err := imagePPTRevision(row, req.ExpectedRevision); err != nil {
			return err
		}
		doc, err := imagePPTDoc(row)
		if err != nil {
			return err
		}
		hash, err := imagePPTInputHash(doc, req.PageID, req.Purpose)
		if err != nil {
			return err
		}
		current, err := imagePPTCurrentSignature(repo, task)
		if err != nil {
			return err
		}
		if current != signature {
			return imagePPTError("image_ppt_quote_changed", "模型配置已变化，请重新报价")
		}
		now := time.Now().UTC()
		out = &ImagePPTQuote{ID: newID(), ProjectID: id, PageID: req.PageID, Purpose: req.Purpose, Revision: row.Revision, InputHash: hash, Model: task.Model, BillingMode: "free", Quantity: 1, ExpiresAt: now.Add(5 * time.Minute), Options: map[string]any{}}
		if order != nil {
			out.BillingMode, out.AmountMicrocredits, out.MaxChargeMicrocredits = order.BillingMode, order.AmountMicrocredits, order.AmountMicrocredits
			if !imagePPTImagePurpose(req.Purpose) {
				out.Quantity = order.Quantity
			}
			out.Estimated = order.BillingMode == "token" || order.BillingMode == "image_usage"
		}
		var resolved map[string]any
		_ = json.Unmarshal([]byte(task.InputJSON), &resolved)
		config, _ := resolved["config"].(map[string]any)
		for _, key := range []string{"size", "quality", "imageResolution", "imageParameters", "count", "transparentBackground", "priceTierId"} {
			if v, ok := config[key]; ok {
				out.Options[key] = v
			}
		}
		if imagePPTImagePurpose(req.Purpose) {
			out.Options["aspectRatio"] = aspect
		}
		if err := validateCreationJSON(out); err != nil {
			return err
		}
		q := model.ImagePPTQuote{ID: out.ID, UserID: userID, ProjectID: id, PageID: req.PageID, Purpose: req.Purpose, Revision: row.Revision, InputHash: hash, RequestHash: imagePPTHash(safe), PriceSignature: signature, PublicJSON: imagePPTEncode(out), MaxChargeMicrocredits: out.MaxChargeMicrocredits, ExpiresAt: out.ExpiresAt, CreatedAt: now}
		if err := s.imagePPTQuota(repo, userID, int64(len(q.PublicJSON)+512), false); err != nil {
			return err
		}
		if err := repo.Create(&q); err != nil {
			return err
		}
		return imagePPTSetDraftRefs(repo, userID, id, "quote:"+q.ID, doc.ImagePPTDraft, refs)
	})
	s.storageMu.Unlock()
	if err != nil {
		return nil, imagePPTMapError(err)
	}
	return out, nil
}

func imagePPTElementPromptTarget(doc imagePPTDocument, pageID, key string) bool {
	kind, id, ok := strings.Cut(key, ":")
	if !ok || id == "" {
		return false
	}
	if kind == "asset" && pageID == "" {
		for _, ref := range doc.ProjectAssets {
			if ref.AssetID == id {
				return true
			}
		}
		for _, page := range doc.Pages {
			for _, ref := range page.AssetRefs {
				if ref.AssetID == id {
					return true
				}
			}
		}
	}
	if kind == "need" && pageID != "" {
		index, err := strconv.Atoi(id)
		if err != nil || index < 0 {
			return false
		}
		for _, page := range doc.Pages {
			if page.ID == pageID {
				return index < len(page.AssetNeeds)
			}
		}
	}
	if kind == "draft" && pageID == "" {
		for _, element := range doc.ElementDrafts {
			if element.ID == id {
				return true
			}
		}
	}
	return false
}

func (s *Service) StartImagePPTGeneration(userID, id string, req ImagePPTGenerationRequest) (*ImagePPTGeneration, error) {
	key := strings.TrimSpace(req.IdempotencyKey)
	if key == "" || len(key) > 160 || strings.ContainsAny(key, "\x00\r\n") {
		return nil, BadAuthRequest("有效的幂等键为必填项")
	}
	// Read only enough to identify the safe task schema. Ownership is also checked
	// again under the project lock before any task, credit or association is written.
	quote, err := s.repo.ImagePPTQuote(userID, id, req.QuoteID)
	if err != nil {
		return nil, imagePPTMapError(err)
	}
	old, oldErr := s.repo.ImagePPTGenerationByKey(userID, id, key)
	if oldErr != nil && !errors.Is(oldErr, gorm.ErrRecordNotFound) {
		return nil, oldErr
	}
	var frozen imagePPTDocument
	if oldErr == nil {
		if old.QuoteID != req.QuoteID {
			return nil, imagePPTError("image_ppt_idempotency_conflict", "幂等键已用于其他生成参数")
		}
		frozen, err = imagePPTFrozenGenerationDocument(old)
	} else {
		var row *model.ImagePPTProject
		row, err = s.repo.ImagePPTProject(userID, id)
		if err == nil {
			err = imagePPTRevision(row, quote.Revision)
		}
		if err == nil {
			frozen, err = imagePPTDoc(row)
		}
	}
	if err != nil {
		return nil, imagePPTMapError(err)
	}
	if oldErr != nil {
		old = nil
	}
	pinned, err := imagePPTPinGenerationReferences(s.repo, userID, id, frozen, quote.PageID, quote.Purpose, req.Task, old)
	if err != nil {
		return nil, err
	}
	// The oldest generation snapshots omitted the document and supported only 16:9.
	aspectRatio := imagePPTGenerationAspect(quote.Purpose, firstNonEmpty(frozen.AspectRatio, "16:9"))
	safe, refs, err := s.imagePPTSafeTask(userID, id, quote.Purpose, aspectRatio, pinned)
	if err != nil {
		return nil, err
	}
	requestHash := imagePPTHash(safe)
	if oldErr == nil {
		if old.RequestHash != requestHash {
			return nil, imagePPTError("image_ppt_idempotency_conflict", "幂等键已用于其他生成参数")
		}
		return s.imagePPTGenerationResult(userID, id, old)
	}
	if !time.Now().Before(quote.ExpiresAt) {
		return nil, imagePPTError("image_ppt_quote_expired", "报价已过期，请重新报价")
	}
	if quote.RequestHash != requestHash {
		return nil, imagePPTError("image_ppt_quote_changed", "生成参数已变化，请重新报价")
	}
	task, order, signature, err := s.prepareImagePPTTask(userID, safe, aspectRatio, false)
	if err != nil {
		return nil, err
	}
	var gen *model.ImagePPTGeneration
	created := false
	s.storageMu.Lock()
	err = s.repo.MutateImagePPT(userID, id, func(row *model.ImagePPTProject, repo *repository.Repository) error {
		old, oldErr := repo.ImagePPTGenerationByKey(userID, id, key)
		if oldErr == nil {
			if old.QuoteID != req.QuoteID || old.RequestHash != requestHash {
				return imagePPTError("image_ppt_idempotency_conflict", "幂等键已用于其他生成参数")
			}
			gen = old
			return nil
		}
		if !errors.Is(oldErr, gorm.ErrRecordNotFound) {
			return oldErr
		}
		q, err := repo.ImagePPTQuote(userID, id, req.QuoteID)
		if err != nil {
			return err
		}
		if q.GenerationID != "" {
			return imagePPTError("image_ppt_idempotency_conflict", "报价已提交，请使用原幂等键查询")
		}
		if !time.Now().Before(q.ExpiresAt) {
			return imagePPTError("image_ppt_quote_expired", "报价已过期，请重新报价")
		}
		if err := imagePPTRevision(row, q.Revision); err != nil {
			return err
		}
		doc, err := imagePPTDoc(row)
		if err != nil {
			return err
		}
		hash, err := imagePPTInputHash(doc, q.PageID, q.Purpose)
		if err != nil {
			return err
		}
		if hash != q.InputHash || requestHash != q.RequestHash {
			return imagePPTError("image_ppt_quote_changed", "生成内容或参数已变化，请重新报价")
		}
		current, err := imagePPTCurrentSignature(repo, task)
		if err != nil {
			return err
		}
		if signature != q.PriceSignature || current != q.PriceSignature {
			return imagePPTError("image_ppt_quote_changed", "模型或价格已更新，请重新报价")
		}
		amount := int64(0)
		if order != nil {
			amount = order.AmountMicrocredits
		}
		if amount != q.MaxChargeMicrocredits {
			return imagePPTError("image_ppt_quote_changed", "报价金额已变化，请重新报价")
		}
		now := time.Now().UTC()
		snapshot := doc.ImagePPTDraft
		snapshot.SourceDocuments = nil
		gen = &model.ImagePPTGeneration{ID: newID(), UserID: userID, ProjectID: id, IdempotencyKey: key, QuoteID: q.ID, TaskID: task.ID, PageID: q.PageID, Purpose: q.Purpose, Revision: q.Revision, InputHash: q.InputHash, RequestHash: requestHash, SnapshotJSON: imagePPTEncode(struct {
			Document ImagePPTDraft     `json:"document"`
			Task     CreateTaskRequest `json:"task"`
		}{snapshot, safe}), CreatedAt: now}
		if err := s.imagePPTQuota(repo, userID, int64(len(gen.SnapshotJSON)+1024), false); err != nil {
			return err
		}
		// Quote ceiling is enforced for image-usage and token settlement as well as
		// fixed requests; the generic billing layer honors ChargeLimitSet, even zero.
		if order != nil {
			order.ChargeLimitSet = true
			order.ChargeLimitMicrocredits = q.MaxChargeMicrocredits
			order.IdempotencyKey = "image-ppt:" + gen.ID
			task.BillingOrderID = order.ID
		}
		task.AuthorizedChargeMicrocredits = q.MaxChargeMicrocredits
		var protected map[string]any
		if err := json.Unmarshal([]byte(task.InputJSON), &protected); err != nil {
			return err
		}
		if err := s.protectTaskSecrets(protected); err != nil {
			return err
		}
		task.InputJSON = imagePPTEncode(protected)
		policy, err := platform.New(repo, nil, nil).RuntimePolicy()
		if err != nil {
			return err
		}
		if err := imagePPTSetDraftRefs(repo, userID, id, "input:"+gen.ID, doc.ImagePPTDraft, refs); err != nil {
			return err
		}
		if err := createTaskWithStorageQuotaRepository(repo, task, order, policy); err != nil {
			return err
		}
		if err := repo.Create(gen); err != nil {
			return err
		}
		q.GenerationID = gen.ID
		if err := repo.Save(q); err != nil {
			return err
		}
		created = true
		return nil
	})
	s.storageMu.Unlock()
	if err != nil {
		return nil, imagePPTMapError(err)
	}
	if created {
		s.wakeTaskDispatcher()
	}
	return s.imagePPTGenerationResult(userID, id, gen)
}

func (s *Service) imagePPTGenerationResult(userID, id string, gen *model.ImagePPTGeneration) (*ImagePPTGeneration, error) {
	tasks, err := s.repo.ImagePPTTasks(userID, []string{gen.TaskID})
	if err != nil {
		return nil, err
	}
	var task model.Task
	if len(tasks) > 0 {
		task = tasks[0]
	}
	versions, err := s.repo.ImagePPTVersions(userID, id)
	if err != nil {
		return nil, err
	}
	out := imagePPTGenerationView(*gen, task, versions)
	return &out, nil
}
