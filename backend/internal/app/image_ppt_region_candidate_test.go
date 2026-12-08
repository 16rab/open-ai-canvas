package app

import (
	"bytes"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/png"
	"math"
	"os"
	"testing"

	"golang.org/x/image/draw"
	"yingce/backend/internal/kernel"
	"yingce/backend/internal/model"
)

func TestImagePPTRegionCandidatePixelFidelity(t *testing.T) {
	bounds := image.Rect(0, 0, 100, 60)
	selections := []image.Rectangle{image.Rect(63, 32, 88, 54), image.Rect(4, 8, 28, 25)}
	base := image.NewNRGBA64(bounds)
	for y := range bounds.Dy() {
		for x := range bounds.Dx() {
			base.SetNRGBA64(x, y, color.NRGBA64{R: uint16(x*101 + 37), G: 54321, B: 3123, A: uint16(y * 1001)})
		}
	}
	for _, size := range []image.Point{{X: 100, Y: 60}, {X: 50, Y: 30}} {
		edited := image.NewNRGBA64(image.Rectangle{Max: size})
		for y := range size.Y {
			for x := range size.X {
				edited.SetNRGBA64(x, y, color.NRGBA64{R: uint16(x * 601), G: uint16(y * 1001), A: 65535})
			}
		}
		full := image.NewNRGBA64(bounds)
		draw.CatmullRom.Scale(full, bounds, edited, edited.Bounds(), draw.Src, nil)
		var encoded bytes.Buffer
		if err := png.Encode(&encoded, imagePPTCompositeRegions(base, edited, selections)); err != nil {
			t.Fatal(err)
		}
		result, err := png.Decode(&encoded)
		if err != nil {
			t.Fatal(err)
		}
		for y := range bounds.Dy() {
			for x := range bounds.Dx() {
				want := base.NRGBA64At(x, y)
				for _, selection := range selections {
					if image.Pt(x, y).In(selection) {
						want = full.NRGBA64At(x, y)
						break
					}
				}
				if got := result.At(x, y); got != want {
					t.Fatalf("source %v pixel (%d,%d): got %v, want %v", size, x, y, got, want)
				}
			}
		}
	}
}

func TestImagePPTRegionCandidatePreservesTransparentPaletteColor(t *testing.T) {
	bounds := image.Rect(0, 0, 2, 1)
	original := color.NRGBA{R: 19, G: 37, B: 127}
	base := image.NewPaletted(bounds, color.Palette{original})
	edited := image.NewNRGBA(bounds)
	var encoded bytes.Buffer
	if err := png.Encode(&encoded, imagePPTCompositeRegions(base, edited, []image.Rectangle{image.Rect(0, 0, 1, 1)})); err != nil {
		t.Fatal(err)
	}
	result, err := png.Decode(&encoded)
	if err != nil {
		t.Fatal(err)
	}
	if got := result.At(1, 0); got != original {
		t.Fatalf("transparent palette color changed: got %v, want %v", got, original)
	}
}

func TestImagePPTRegionCandidateJSON(t *testing.T) {
	for _, tc := range []struct {
		name  string
		body  string
		count int
	}{
		{"legacy", `"x":0,"y":0,"width":1,"height":1`, 1},
		{"array", `"regions":[{"x":0,"y":0,"width":1,"height":1}]`, 1},
		{"empty", `"regions":[]`, 0},
		{"null", `"regions":null`, 0},
		{"mixed zero width", `"regions":[{"x":0,"y":0,"width":1,"height":1}],"width":0`, 0},
		{"mixed null y", `"regions":[{"x":0,"y":0,"width":1,"height":1}],"y":null`, 0},
		{"mixed null array", `"regions":null,"x":0,"y":0,"width":1,"height":1`, 0},
		{"missing coordinate", `"regions":[{"y":0,"width":1,"height":1}]`, 0},
		{"null coordinate", `"regions":[{"x":null,"y":0,"width":1,"height":1}]`, 0},
		{"fractional width", `"regions":[{"x":0,"y":0,"width":1.5,"height":1}]`, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var req ImagePPTRegionCandidateRequest
			err := json.Unmarshal([]byte(`{"expectedRevision":3,"baseVersionId":"base","editedResourceId":"edit",`+tc.body+`}`), &req)
			var regions []ImagePPTRegion
			if err == nil {
				regions, err = req.regionInputs()
			}
			if tc.count == 0 {
				if err == nil {
					t.Fatal("invalid request accepted")
				}
				return
			}
			if err != nil || len(regions) != tc.count || req.ExpectedRevision != 3 || req.BaseVersionID != "base" || req.EditedResourceID != "edit" {
				t.Fatalf("invalid decoding: request=%+v regions=%+v err=%v", req, regions, err)
			}
		})
	}
}

func TestImagePPTRegionCandidateValidationAndAdoption(t *testing.T) {
	s, db, project, baseResource := imagePPTAssetOfflineFixture(t)
	if err := db.AutoMigrate(&model.UserDailyUploadUsage{}, &model.ResourceOffloadJob{}, &model.UploadReservation{}, &model.UserStorageGrant{}, &model.UserStorageState{}); err != nil {
		t.Fatal(err)
	}
	_, asset := imagePPTAssetCreateFixture(t, s, project.ID, baseResource.ID)
	draft := imagePPTAssetDraftFromProject(project)
	draft.Pages[0].AssetRefs = []ImagePPTAssetRef{{AssetID: asset.ID, VersionID: asset.LatestVersionID}}
	draft.Pages[0].OriginalAssetID = asset.ID
	project, err := s.SaveImagePPTProject("owner", project.ID, ImagePPTSaveRequest{ImagePPTDraft: draft, ExpectedRevision: project.Revision})
	if err != nil {
		t.Fatal(err)
	}
	base := imagePPTOfflineVersion(t, s, db, project, "page-a", "adopted-base", baseResource.ID, true, false)
	edited := imagePPTOfflineImage(t, s, "region-edited", "owner")
	foreign := imagePPTOfflineImage(t, s, "region-foreign", "stranger")
	mismatch := imagePPTOfflineImage(t, s, "region-mismatch", "owner")
	writeEdit := func(resource *model.Resource, w, h int) {
		t.Helper()
		var pngData bytes.Buffer
		img := image.NewRGBA(image.Rect(0, 0, w, h))
		draw.Draw(img, img.Bounds(), image.NewUniform(color.RGBA{R: 255, A: 255}), image.Point{}, draw.Src)
		if err := png.Encode(&pngData, img); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(s.resourceObjectPath(resource.ObjectKey), pngData.Bytes(), 0600); err != nil {
			t.Fatal(err)
		}
		resource.Width, resource.Height, resource.Size = w, h, int64(pngData.Len())
	}
	writeEdit(&edited, 808, 450) // Exactly 1% wider than the base ratio, and not the same dimensions.
	writeEdit(&mismatch, 809, 450)
	for _, resource := range []*model.Resource{&edited, &foreign, &mismatch} {
		if err := db.Create(resource).Error; err != nil {
			t.Fatal(err)
		}
	}
	zero, bottom, extreme := 0, 899, math.MaxInt
	req := ImagePPTRegionCandidateRequest{ExpectedRevision: project.Revision, BaseVersionID: base.ID, EditedResourceID: edited.ID, X: &zero, Y: &zero, Width: 12, Height: 11}
	before := imagePPTOfflineState(t, db)
	second, touching := 24, 12
	multi := ImagePPTRegionCandidateRequest{ExpectedRevision: req.ExpectedRevision, BaseVersionID: req.BaseVersionID, EditedResourceID: req.EditedResourceID,
		Regions: []ImagePPTRegion{{X: &zero, Y: &zero, Width: 12, Height: 11}, {X: &second, Y: &zero, Width: 5, Height: 11}, {X: &touching, Y: &zero, Width: 2, Height: 11}},
	}
	for i := len(multi.Regions); i < imagePPTMaxRegions; i++ {
		x := 32 + 2*i
		multi.Regions = append(multi.Regions, ImagePPTRegion{X: &x, Y: &zero, Width: 1, Height: 1})
	}
	withInvalidRegions := func(regions ...ImagePPTRegion) func(*ImagePPTRegionCandidateRequest) {
		return func(r *ImagePPTRegionCandidateRequest) {
			*r = multi
			r.Regions = regions
		}
	}
	for _, tc := range []struct {
		name   string
		status int
		reason string
		change func(*ImagePPTRegionCandidateRequest)
	}{
		{"wrong revision", 409, "image_ppt_revision_conflict", func(r *ImagePPTRegionCandidateRequest) { r.ExpectedRevision++ }},
		{"wrong base", 409, "image_ppt_region_base_changed", func(r *ImagePPTRegionCandidateRequest) { r.BaseVersionID = "another-version" }},
		{"foreign edit", 404, "", func(r *ImagePPTRegionCandidateRequest) { r.EditedResourceID = foreign.ID }},
		{"mismatched aspect", 400, "", func(r *ImagePPTRegionCandidateRequest) { r.EditedResourceID = mismatch.ID }},
		{"out of bounds", 400, "", func(r *ImagePPTRegionCandidateRequest) { r.Y = &bottom }},
		{"overflow", 400, "", func(r *ImagePPTRegionCandidateRequest) { r.X = &extreme; r.Width = math.MaxInt }},
		{"missing coordinate", 400, "", func(r *ImagePPTRegionCandidateRequest) { r.X = nil }},
		{"mixed array and legacy", 400, "", func(r *ImagePPTRegionCandidateRequest) { r.Regions = multi.Regions }},
		{"empty array", 400, "", withInvalidRegions([]ImagePPTRegion{}...)},
		{"too many regions", 400, "", withInvalidRegions(make([]ImagePPTRegion, imagePPTMaxRegions+1)...)},
		{"overlap", 400, "", withInvalidRegions(multi.Regions[0], ImagePPTRegion{X: &zero, Y: &zero, Width: 3, Height: 3})},
		{"duplicate", 400, "", withInvalidRegions(multi.Regions[0], multi.Regions[0])},
		{"later region out of bounds", 400, "", withInvalidRegions(multi.Regions[0], ImagePPTRegion{X: &second, Y: &bottom, Width: 5, Height: 2})},
		{"later region overflow", 400, "", withInvalidRegions(multi.Regions[0], ImagePPTRegion{X: &second, Y: &zero, Width: math.MaxInt, Height: 1})},
	} {
		t.Run(tc.name, func(t *testing.T) {
			invalid := req
			tc.change(&invalid)
			_, err := s.CreateImagePPTRegionCandidate("owner", project.ID, "page-a", invalid)
			var appErr *kernel.AppError
			if !errors.As(err, &appErr) || appErr.Status != tc.status {
				t.Fatalf("expected HTTP %d error, got %v", tc.status, err)
			}
			if tc.reason != "" {
				imagePPTAssertReason(t, err, tc.reason)
			}
		})
	}
	if after := imagePPTOfflineState(t, db); after != before {
		t.Fatal("validation changed persistent state")
	}
	baseHash := base.InputHash
	if err := db.Model(&base).Update("input_hash", "stale").Error; err != nil {
		t.Fatal(err)
	}
	_, err = s.CreateImagePPTRegionCandidate("owner", project.ID, "page-a", req)
	imagePPTAssertReason(t, err, "image_ppt_candidate_outdated")
	if err := db.Model(&base).Update("input_hash", baseHash).Error; err != nil {
		t.Fatal(err)
	}
	var resourceCountBefore int64
	if err := db.Model(&model.Resource{}).Count(&resourceCountBefore).Error; err != nil {
		t.Fatal(err)
	}
	out, err := s.CreateImagePPTRegionCandidate("owner", project.ID, "page-a", multi)
	if err != nil {
		t.Fatal(err)
	}
	var resourceCountAfter int64
	if err := db.Model(&model.Resource{}).Count(&resourceCountAfter).Error; err != nil {
		t.Fatal(err)
	}
	if resourceCountAfter != resourceCountBefore+1 {
		t.Fatalf("expected one uploaded resource, got %d", resourceCountAfter-resourceCountBefore)
	}
	page := out.Pages[0]
	if out.Revision != project.Revision || page.AdoptedVersionID != base.ID || len(page.Versions) != 2 || len(out.Generations) != 0 {
		t.Fatalf("expected candidate-only write, got %+v", page)
	}
	candidate := page.Versions[0]
	if candidate.ID == base.ID {
		candidate = page.Versions[1]
	}
	if candidate.Adopted || candidate.Stale || candidate.ResourceID == edited.ID || candidate.ResourceID == base.ResourceID || candidate.Width != 1600 || candidate.Height != 900 {
		t.Fatalf("invalid candidate: %+v", candidate)
	}
	var persisted model.ImagePPTVersion
	if err := db.First(&persisted, "id = ?", candidate.ID).Error; err != nil {
		t.Fatal(err)
	}
	if persisted.SourceVersionID != base.ID || persisted.TaskID != "" || persisted.GenerationID != "" {
		t.Fatalf("invalid candidate lineage: %+v", persisted)
	}
	var ref model.ImagePPTResourceRef
	if err := db.First(&ref, "project_id = ? AND scope = ? AND resource_id = ?", project.ID, "composition:"+candidate.ID, candidate.ResourceID).Error; err != nil {
		t.Fatal(err)
	}
	imageOut, err := s.imagePPTReadCompositionImage("owner", candidate.ResourceID)
	if err != nil {
		t.Fatal(err)
	}
	for _, pt := range []image.Point{{X: 11, Y: 10}, {X: 12, Y: 10}, {X: 28, Y: 10}} {
		r, _, _, a := imageOut.At(pt.X, pt.Y).RGBA()
		if r != 65535 || a != 65535 {
			t.Fatalf("expected edited pixel at %v", pt)
		}
	}
	for _, pt := range []image.Point{{X: 14, Y: 10}, {X: 23, Y: 10}, {X: 29, Y: 10}} {
		if _, _, _, alpha := imageOut.At(pt.X, pt.Y).RGBA(); alpha != 0 {
			t.Fatalf("pixel outside union changed at %v", pt)
		}
	}
	adopted, err := s.AdoptImagePPTVersion("owner", project.ID, "page-a", ImagePPTAdoptRequest{ExpectedRevision: out.Revision, VersionID: candidate.ID})
	if err != nil {
		t.Fatal(err)
	}
	if adopted.Pages[0].AdoptedVersionID != candidate.ID || len(adopted.Pages[0].Versions) != 2 {
		t.Fatalf("adoption recomposed the original asset: %+v", adopted.Pages[0])
	}
}
