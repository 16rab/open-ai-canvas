package app

import (
	"encoding/json"
	"image"
	"time"

	"golang.org/x/image/draw"
	"yingce/backend/internal/kernel"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

const imagePPTMaxRegions = 16

func (req *ImagePPTRegionCandidateRequest) UnmarshalJSON(data []byte) error {
	type request ImagePPTRegionCandidateRequest
	var decoded struct {
		request
		Regions json.RawMessage `json:"regions"`
		X       json.RawMessage `json:"x"`
		Y       json.RawMessage `json:"y"`
		Width   json.RawMessage `json:"width"`
		Height  json.RawMessage `json:"height"`
	}
	if err := json.Unmarshal(data, &decoded); err != nil {
		return err
	}
	*req = ImagePPTRegionCandidateRequest(decoded.request)
	// Check presence so zero and null legacy fields cannot bypass exclusivity.
	if decoded.Regions != nil {
		if decoded.X != nil || decoded.Y != nil || decoded.Width != nil || decoded.Height != nil {
			return BadAuthRequest("regions 不得与单选区字段同时提交")
		}
		if err := json.Unmarshal(decoded.Regions, &req.Regions); err != nil {
			return err
		}
		if req.Regions == nil {
			return BadAuthRequest("regions 必须是非空数组")
		}
		return nil
	}
	return json.Unmarshal(data, (*request)(req))
}

func (req ImagePPTRegionCandidateRequest) regionInputs() ([]ImagePPTRegion, error) {
	regions := req.Regions
	if regions == nil {
		regions = []ImagePPTRegion{{X: req.X, Y: req.Y, Width: req.Width, Height: req.Height}}
	} else if req.X != nil || req.Y != nil || req.Width != 0 || req.Height != 0 {
		return nil, BadAuthRequest("regions 不得与单选区字段同时提交")
	}
	if len(regions) == 0 || len(regions) > imagePPTMaxRegions {
		return nil, BadAuthRequest("须提交 1 至 16 个局部范围")
	}
	for _, region := range regions {
		if region.X == nil || region.Y == nil || *region.X < 0 || *region.Y < 0 || region.Width < 1 || region.Height < 1 {
			return nil, BadAuthRequest("须指定当前采用图、编辑结果和有效的像素范围")
		}
	}
	return regions, nil
}

func imagePPTRegionBase(row *model.ImagePPTProject, repo *repository.Repository, pageID string, req ImagePPTRegionCandidateRequest) (*model.ImagePPTVersion, error) {
	if err := imagePPTRevision(row, req.ExpectedRevision); err != nil {
		return nil, err
	}
	doc, err := imagePPTDoc(row)
	if err != nil {
		return nil, err
	}
	state, ok := doc.States[pageID]
	if !ok {
		return nil, kernel.NotFound("页面不存在")
	}
	if state.AdoptedVersionID != req.BaseVersionID {
		return nil, imagePPTError("image_ppt_region_base_changed", "当前采用图已变更，请重新选择局部范围")
	}
	return imagePPTAdoptionCandidate(repo, row.UserID, row.ID, pageID, req.BaseVersionID, state.InputHash)
}

func imagePPTCompositeRegions(base, edited image.Image, rects []image.Rectangle) image.Image {
	bounds := image.Rectangle{Max: base.Bounds().Size()}
	type slideImage interface {
		draw.Image
		SubImage(image.Rectangle) image.Image
	}
	var newSlide func(image.Rectangle) slideImage
	// Preserve unassociated alpha and the base's bit depth outside the replacement.
	switch base.(type) {
	case *image.NRGBA64, *image.RGBA64, *image.Gray16:
		newSlide = func(r image.Rectangle) slideImage { return image.NewNRGBA64(r) }
	default:
		newSlide = func(r image.Rectangle) slideImage { return image.NewNRGBA(r) }
	}
	output := newSlide(bounds)
	if paletted, ok := base.(*image.Paletted); ok {
		for y := range bounds.Dy() {
			for x := range bounds.Dx() {
				output.Set(x, y, paletted.At(x+base.Bounds().Min.X, y+base.Bounds().Min.Y))
			}
		}
	} else {
		draw.Draw(output, bounds, base, base.Bounds().Min, draw.Src)
	}
	if edited.Bounds().Size() != bounds.Size() {
		if len(rects) == 1 {
			patch := output.SubImage(rects[0]).(draw.Image)
			draw.CatmullRom.Scale(patch, bounds, edited, edited.Bounds(), draw.Src, nil)
			return output
		}
		patchBounds := rects[0]
		for _, rect := range rects[1:] {
			patchBounds = patchBounds.Union(rect)
		}
		// Scale once in full-slide coordinates, then copy only the selected pixels.
		patch := newSlide(patchBounds)
		draw.CatmullRom.Scale(patch, bounds, edited, edited.Bounds(), draw.Src, nil)
		edited = patch
		for _, rect := range rects {
			draw.Draw(output, rect, edited, rect.Min, draw.Src)
		}
	} else {
		for _, rect := range rects {
			draw.Draw(output, rect, edited, edited.Bounds().Min.Add(rect.Min), draw.Src)
		}
	}
	return output
}

func (s *Service) CreateImagePPTRegionCandidate(userID, id, pageID string, req ImagePPTRegionCandidateRequest) (*ImagePPTProject, error) {
	if req.ExpectedRevision < 1 || req.BaseVersionID == "" || req.EditedResourceID == "" {
		return nil, BadAuthRequest("须指定当前采用图、编辑结果和有效的像素范围")
	}
	regions, err := req.regionInputs()
	if err != nil {
		return nil, err
	}
	var base *model.ImagePPTVersion
	err = s.repo.InspectImagePPT(userID, id, func(row *model.ImagePPTProject, repo *repository.Repository) error {
		var err error
		base, err = imagePPTRegionBase(row, repo, pageID, req)
		return err
	})
	if err != nil {
		return nil, imagePPTMapError(err)
	}
	readImage := func(resourceID string) (image.Image, error) {
		resource, stream, err := s.OpenResource(userID, resourceID)
		if err != nil {
			return nil, imagePPTMapError(err)
		}
		defer stream.Close()
		return imagePPTDecodeCompositionImage(resource, stream)
	}
	baseImage, err := readImage(base.ResourceID)
	if err != nil {
		return nil, err
	}
	size := baseImage.Bounds().Size()
	rects := make([]image.Rectangle, 0, len(regions))
	for _, region := range regions {
		x, y := *region.X, *region.Y
		if x >= size.X || y >= size.Y || region.Width > size.X-x || region.Height > size.Y-y {
			return nil, BadAuthRequest("局部范围必须完全位于采用图内")
		}
		rect := image.Rect(x, y, x+region.Width, y+region.Height)
		for _, previous := range rects {
			if rect.Overlaps(previous) {
				return nil, BadAuthRequest("局部范围不得重叠")
			}
		}
		rects = append(rects, rect)
	}
	editedImage, err := readImage(req.EditedResourceID)
	if err != nil {
		return nil, err
	}
	editedSize := editedImage.Bounds().Size()
	a, b := int64(editedSize.X)*int64(size.Y), int64(size.X)*int64(editedSize.Y)
	if 100*(max(a, b)-min(a, b)) > b {
		return nil, BadAuthRequest("编辑结果必须为整页图片，且与采用图的宽高比偏差不超过 1%")
	}
	output := imagePPTCompositeRegions(baseImage, editedImage, rects)
	resource, err := s.imagePPTUploadComposition(userID, "slide-region-candidate.png", output)
	if err != nil {
		return nil, err
	}
	s.storageMu.Lock()
	err = s.repo.MutateImagePPT(userID, id, func(row *model.ImagePPTProject, repo *repository.Repository) error {
		current, err := imagePPTRegionBase(row, repo, pageID, req)
		if err != nil {
			return err
		}
		if current.ResourceID != base.ResourceID {
			return imagePPTError("image_ppt_region_base_changed", "当前采用图已变更，请重新选择局部范围")
		}
		if err := s.imagePPTQuota(repo, userID, 2*512, false); err != nil {
			return err
		}
		candidate := model.ImagePPTVersion{
			ID: newID(), UserID: userID, ProjectID: id, PageID: pageID,
			SourceVersionID: base.ID, ResourceID: resource.ID, InputHash: current.InputHash,
			Width: resource.Width, Height: resource.Height, CreatedAt: time.Now().UTC(),
		}
		if err := repo.InsertImagePPTVersion(&candidate); err != nil {
			return err
		}
		return repo.SetImagePPTResourceRefs(userID, id, "composition:"+candidate.ID, []string{resource.ID})
	})
	s.storageMu.Unlock()
	if err != nil {
		// As with adoption compositions, an unattached upload is reclaimed by resource cleanup.
		return nil, imagePPTMapError(err)
	}
	return s.ImagePPTProjectDetail(userID, id)
}
