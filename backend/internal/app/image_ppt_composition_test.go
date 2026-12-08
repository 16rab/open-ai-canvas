package app

import (
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"os"
	"testing"

	"yingce/backend/internal/model"
)

func TestImagePPTOriginalCompositionAdoption(t *testing.T) {
	s, db, project, original := imagePPTAssetOfflineFixture(t)
	if err := db.AutoMigrate(&model.UserDailyUploadUsage{}, &model.ResourceOffloadJob{}, &model.UploadReservation{}, &model.UserStorageGrant{}, &model.UserStorageState{}); err != nil {
		t.Fatal(err)
	}
	background := imagePPTOfflineImage(t, s, "generated-background", "owner")
	if err := db.Create(&background).Error; err != nil {
		t.Fatal(err)
	}
	red := color.RGBA{R: 255, A: 255}
	img := image.NewRGBA(image.Rect(0, 0, original.Width, original.Height))
	draw.Draw(img, img.Bounds(), image.NewUniform(red), image.Point{}, draw.Src)
	file, err := os.Create(s.resourceObjectPath(original.ObjectKey))
	if err != nil {
		t.Fatal(err)
	}
	if err := png.Encode(file, img); err != nil {
		_ = file.Close()
		t.Fatal(err)
	}
	if err := file.Close(); err != nil {
		t.Fatal(err)
	}
	_, asset := imagePPTAssetCreateFixture(t, s, project.ID, original.ID)
	row, err := s.repo.ImagePPTProject("owner", project.ID)
	if err != nil {
		t.Fatal(err)
	}
	doc, err := imagePPTDoc(row)
	if err != nil {
		t.Fatal(err)
	}
	doc.Pages[0].AssetRefs = []ImagePPTAssetRef{{AssetID: asset.ID, VersionID: asset.LatestVersionID}}
	doc.Pages[0].OriginalAssetID = asset.ID
	saved, err := s.SaveImagePPTProject("owner", project.ID, ImagePPTSaveRequest{ImagePPTDraft: doc.ImagePPTDraft, ExpectedRevision: project.Revision})
	if err != nil {
		t.Fatal(err)
	}
	base := imagePPTOfflineVersion(t, s, db, saved, "page-a", "base-v1", background.ID, false, false)
	adopted, err := s.AdoptImagePPTVersion("owner", project.ID, "page-a", ImagePPTAdoptRequest{ExpectedRevision: saved.Revision, VersionID: base.ID})
	if err != nil {
		t.Fatal(err)
	}
	page := adopted.Pages[0]
	if page.AdoptedVersionID == "" || page.AdoptedVersionID == base.ID || page.Stale || len(page.Versions) != 2 {
		t.Fatalf("expected separate adopted composition, got %+v", page)
	}
	var resourceID string
	for _, version := range page.Versions {
		if version.Adopted {
			resourceID = version.ResourceID
		}
	}
	result, err := s.imagePPTReadCompositionImage("owner", resourceID)
	if err != nil {
		t.Fatal(err)
	}
	if result.At(1200, 450) != red || result.At(400, 450) != (color.RGBA{}) {
		// PNG may decode into NRGBA, so compare its premultiplied channel values.
		r, g, b, a := result.At(1200, 450).RGBA()
		_, _, _, leftAlpha := result.At(400, 450).RGBA()
		if r != 65535 || g != 0 || b != 0 || a != 65535 || leftAlpha != 0 {
			t.Fatal("composition changed the background outside the reserved area or altered the source in the center")
		}
	}
	row, err = s.repo.ImagePPTProject("owner", project.ID)
	if err != nil {
		t.Fatal(err)
	}
	doc, err = imagePPTDoc(row)
	if err != nil {
		t.Fatal(err)
	}
	request, err := imagePPTPinReview(s.repo, "owner", project.ID, doc, "page-a", CreateTaskRequest{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if refs := request.Input["referenceImages"].([]any); len(refs) != 1 || refs[0].(map[string]any)["storageKey"] != "resource:"+resourceID {
		t.Fatalf("review must pin the composed adopted image: %+v", refs)
	}
}
