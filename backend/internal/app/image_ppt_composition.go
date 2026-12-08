package app

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"io"

	"golang.org/x/image/draw"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

func imagePPTOriginalRef(page ImagePPTPageDraft) (ImagePPTAssetRef, bool) {
	for _, ref := range page.AssetRefs {
		if ref.AssetID == page.OriginalAssetID {
			return ref, true
		}
	}
	return ImagePPTAssetRef{}, false
}

func imagePPTComposeOriginal(background, original image.Image) *image.RGBA {
	bounds := background.Bounds()
	width, height := bounds.Dx(), bounds.Dy()
	output := image.NewRGBA(image.Rect(0, 0, width, height))
	draw.Draw(output, output.Bounds(), background, bounds.Min, draw.Src)
	panel := image.Rect(width*54/100, height*14/100, width*96/100, height*86/100)
	draw.Draw(output, panel, image.NewUniform(color.White), image.Point{}, draw.Src)
	area := panel.Inset(min(width, height) / 50)
	source := original.Bounds()
	w := max(1, min(area.Dx(), area.Dy()*source.Dx()/source.Dy()))
	h := max(1, min(area.Dy(), area.Dx()*source.Dy()/source.Dx()))
	point := area.Min.Add(image.Pt((area.Dx()-w)/2, (area.Dy()-h)/2))
	draw.CatmullRom.Scale(output, image.Rectangle{Min: point, Max: point.Add(image.Pt(w, h))}, original, source, draw.Over, nil)
	return output
}

func (s *Service) imagePPTReadCompositionImage(userID, resourceID string) (image.Image, error) {
	resource, stream, err := s.OpenResource(userID, resourceID)
	if err != nil {
		return nil, imagePPTError("image_ppt_composition_unavailable", "无法读取候选图或原始素材")
	}
	defer stream.Close()
	return imagePPTDecodeCompositionImage(resource, stream)
}

func imagePPTDecodeCompositionImage(resource *model.Resource, stream io.Reader) (image.Image, error) {
	const maxBytes = 32 << 20
	if resource.Kind != "image" || resource.Size > maxBytes {
		return nil, BadAuthRequest("原样合成仅支持不超过 32 MiB 的图片")
	}
	data, err := io.ReadAll(io.LimitReader(stream, maxBytes+1))
	if err != nil || len(data) > maxBytes {
		return nil, BadAuthRequest("无法完整读取合成图片")
	}
	config, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || config.Width < 32 || config.Height < 32 || config.Width > 24_000_000/config.Height {
		return nil, BadAuthRequest("图片不可解码或尺寸超出合成范围")
	}
	result, _, err := image.Decode(bytes.NewReader(data))
	if err != nil || result.Bounds().Size() != image.Pt(config.Width, config.Height) {
		return nil, BadAuthRequest("无法解码合成图片")
	}
	return result, nil
}

func (s *Service) imagePPTPrepareComposition(userID, projectID, pageID string, req ImagePPTAdoptRequest) (*model.Resource, error) {
	var originalID, backgroundID string
	err := s.repo.InspectImagePPT(userID, projectID, func(row *model.ImagePPTProject, repo *repository.Repository) error {
		if err := imagePPTRevision(row, req.ExpectedRevision); err != nil {
			return err
		}
		doc, err := imagePPTDoc(row)
		if err != nil {
			return err
		}
		for _, page := range doc.Pages {
			if page.ID != pageID || page.OriginalAssetID == "" {
				continue
			}
			version, err := imagePPTAdoptionCandidate(repo, userID, projectID, pageID, req.VersionID, doc.States[pageID].InputHash)
			if err != nil || (version.GenerationID == "" && version.SourceVersionID != "") {
				return err
			}
			ref, ok := imagePPTOriginalRef(page)
			if !ok {
				return BadAuthRequest("原样合成图片必须绑定到本页")
			}
			resource, err := imagePPTResolveAssetRef(repo, userID, ref)
			if err != nil {
				return err
			}
			originalID, backgroundID = resource.ID, version.ResourceID
			break
		}
		return nil
	})
	if err != nil || originalID == "" {
		return nil, err
	}
	background, err := s.imagePPTReadCompositionImage(userID, backgroundID)
	if err != nil {
		return nil, err
	}
	original, err := s.imagePPTReadCompositionImage(userID, originalID)
	if err != nil {
		return nil, err
	}
	output := imagePPTComposeOriginal(background, original)
	return s.imagePPTUploadComposition(userID, "slide-composition.png", output)
}

func (s *Service) imagePPTUploadComposition(userID, filename string, output image.Image) (*model.Resource, error) {
	var encoded bytes.Buffer
	if err := png.Encode(&encoded, output); err != nil {
		return nil, err
	}
	return s.UploadResourceFile(userID, filename, int64(encoded.Len()), "image", output.Bounds().Dx(), output.Bounds().Dy(), 0, bytes.NewReader(encoded.Bytes()))
}
