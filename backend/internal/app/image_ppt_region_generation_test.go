package app

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
)

func TestImagePPTRegionImageQuotedTask(t *testing.T) {
	s, db, _, _ := creationTestService(t)
	const userID = "user"
	protocol := model.ChannelInterfaceOpenAIImage
	profile := DefaultModelCapabilityConfigForModel(string(protocol), "gpt-image-2")
	profile.Image.Size = ImageSizeConfig{Parameter: "size", Values: []string{"1600x900"}, Default: "1600x900"}
	profile.Image.Quality = ImageQualityConfig{}
	channelModel := model.ChannelModel{ID: "region-image", ChannelID: "channel", ModelKey: "gpt-image-2", Capability: "image", Protocol: protocol, CapabilityConfigJSON: mustEncodeModelCapabilityConfig(t, profile), BillingMode: "fixed_request", UnitPriceMicrocredits: 100, PriceConfigured: true, Enabled: true}
	tier := model.ChannelModelPriceTier{ID: "region-tier", ChannelModelID: channelModel.ID, SelectorKey: "{}", SelectorJSON: "{}", BillingMode: "fixed_request", UnitPriceMicrocredits: 100, PriceConfigured: true, Enabled: true}
	for _, row := range []any{&channelModel, &tier, &model.SystemSetting{Key: featureAvailabilitySettingKey, ValueJSON: `{"imageWorkbenchEnabled":true}`}} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	project, err := s.CreateImagePPTProject(userID, ImagePPTDraft{Title: "Region", AspectRatio: "16:9", Pages: []ImagePPTPageDraft{{ID: "page", Title: "Cover"}}})
	if err != nil {
		t.Fatal(err)
	}
	base := imagePPTOfflineImage(t, s, "region-base", userID)
	if err := db.Create(&base).Error; err != nil {
		t.Fatal(err)
	}
	version := model.ImagePPTVersion{ID: "adopted", UserID: userID, ProjectID: project.ID, PageID: "page", ResourceID: base.ID, InputHash: project.Pages[0].InputHash}
	next := version
	next.ID = "next"
	if err := db.Create([]*model.ImagePPTVersion{&version, &next}).Error; err != nil {
		t.Fatal(err)
	}
	project, err = s.AdoptImagePPTVersion(userID, project.ID, "page", ImagePPTAdoptRequest{ExpectedRevision: project.Revision, VersionID: version.ID})
	if err != nil {
		t.Fatal(err)
	}
	request := ImagePPTQuoteRequest{PageID: "page", ExpectedRevision: project.Revision, Purpose: imagePPTRegionPurpose, Task: CreateTaskRequest{Type: "canvas_image", Prompt: "Edit region x=5 y=10 w=50 h=60", Input: map[string]any{
		imagePPTRegionBaseKey: next.ID,
		"referenceImages":     []any{map[string]any{"storageKey": "resource:client-supplied"}},
		"config":              map[string]any{"channelId": "channel", "model": channelModel.ModelKey, "size": "1600x900"},
	}}}
	_, err = s.QuoteImagePPTGeneration(userID, project.ID, request)
	imagePPTAssertReason(t, err, "image_ppt_region_base_changed")
	request.Task.Input[imagePPTRegionBaseKey] = version.ID
	quote, err := s.QuoteImagePPTGeneration(userID, project.ID, request)
	if err != nil {
		t.Fatal(err)
	}
	if quote.Quantity != 1 || quote.Options["aspectRatio"] != "16:9" || quote.MaxChargeMicrocredits != 100 {
		t.Fatalf("unexpected region quote: %+v", quote)
	}
	start := ImagePPTGenerationRequest{QuoteID: quote.ID, IdempotencyKey: "regional-edit", Task: request.Task}
	generation, err := s.StartImagePPTGeneration(userID, project.ID, start)
	if err != nil {
		t.Fatal(err)
	}
	task, err := s.repo.Task(generation.TaskID)
	if err != nil {
		t.Fatal(err)
	}
	var input map[string]any
	if err := json.Unmarshal([]byte(task.InputJSON), &input); err != nil {
		t.Fatal(err)
	}
	if ids := imagePPTResultResources(input["referenceImages"]); len(ids) != 1 || ids[0] != base.ID || input[imagePPTRegionBaseKey] != version.ID || task.Operation != imagePPTRegionOperation {
		t.Fatalf("queued task did not use the adopted image: %s", task.InputJSON)
	}
	updated, err := s.AdoptImagePPTVersion(userID, project.ID, "page", ImagePPTAdoptRequest{ExpectedRevision: project.Revision, VersionID: next.ID})
	if err != nil {
		t.Fatal(err)
	}
	replayed, err := s.StartImagePPTGeneration(userID, project.ID, start)
	if err != nil || replayed.TaskID != task.ID {
		t.Fatalf("replay did not reuse frozen task: %+v %v", replayed, err)
	}
	start.Task.Input[imagePPTRegionBaseKey] = next.ID
	_, err = s.StartImagePPTGeneration(userID, project.ID, start)
	imagePPTAssertReason(t, err, "image_ppt_idempotency_conflict")
	start.IdempotencyKey = "different-key"
	_, err = s.StartImagePPTGeneration(userID, project.ID, start)
	imagePPTAssertReason(t, err, "image_ppt_revision_conflict")

	// Complete the queued task using the same checkpoint path as the worker.
	task.Status = model.TaskStatusRunning
	if err := db.Save(task).Error; err != nil {
		t.Fatal(err)
	}
	temp, err := s.stageInlineMedia(mediaTestPNG(t))
	if err != nil {
		t.Fatal(err)
	}
	checkpoint := &mediaCheckpoint{Mode: "image", StartedAt: time.Now(), Items: []mediaCheckpointItem{{TempName: temp, MIMEType: "image/png"}}}
	if err := s.saveMediaCheckpoint(task, checkpoint, "local_save"); err != nil {
		t.Fatal(err)
	}
	out, err := s.materializeTaskMedia(context.Background(), task, providerConfig{}, checkpoint)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.saveTaskCompletionWithinStorageQuota(task, []byte(imagePPTEncode(out)), nil, false); err != nil {
		t.Fatal(err)
	}
	detail, err := s.ImagePPTProjectDetail(userID, project.ID)
	if err != nil {
		t.Fatal(err)
	}
	result := detail.Generations[0]
	ids := imagePPTResultResources(out)
	if len(ids) != 1 || result.ResourceID != ids[0] || result.Status != "succeeded" || len(result.VersionIDs) != 0 || len(detail.Pages[0].Versions) != len(updated.Pages[0].Versions) || detail.Pages[0].AdoptedVersionID != next.ID || detail.Revision != updated.Revision {
		t.Fatalf("expected only a task resource, got result %+v, page %+v", result, detail.Pages[0])
	}
	if _, err := s.repo.AssetForUser(userID, generationMediaAssetID(task.ID, 0)); !errors.Is(err, gorm.ErrRecordNotFound) {
		t.Fatalf("raw region edit unexpectedly registered in the library: %v", err)
	}
	if err := s.repo.RequireNoImagePPTResourceReferences(ids); err == nil {
		t.Fatal("raw region result was not protected from deletion")
	}
}
