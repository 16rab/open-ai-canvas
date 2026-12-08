package app

import (
	"encoding/json"
	"errors"
	"math"
	"strings"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/assets"
	"yingce/backend/internal/kernel"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

func (s *Service) CreateImagePPTCanvasCandidate(userID, id, pageID string, req ImagePPTCanvasCandidateRequest) (*ImagePPTCanvasCandidateResult, error) {
	if req.ExpectedRevision < 1 || req.CanvasID != "ppt-"+id || len(req.CanvasID) > 80 || strings.TrimSpace(req.NodeID) == "" || len(req.NodeID) > 160 || req.ResourceID == "" || assets.ValidID(req.ResourceID) != req.ResourceID || len(req.ExpectedInputHash) != 64 {
		return nil, BadAuthRequest("须指定演示文稿的精修画布、图片节点、资源、修订及页面输入指纹")
	}
	var result ImagePPTCanvasCandidateResult
	s.storageMu.Lock()
	defer s.storageMu.Unlock()
	err := s.repo.MutateImagePPT(userID, id, func(row *model.ImagePPTProject, repo *repository.Repository) error {
		if err := imagePPTRevision(row, req.ExpectedRevision); err != nil {
			return err
		}
		doc, err := imagePPTDoc(row)
		if err != nil {
			return err
		}
		state, ok := doc.States[pageID]
		if !ok {
			return kernel.NotFound("页面不存在")
		}
		if req.ExpectedInputHash != state.InputHash {
			return imagePPTError("image_ppt_candidate_outdated", "页面内容已变更，请刷新后重新提交画布图片")
		}
		if err := repo.LockCanvasMutation(userID, req.CanvasID); err != nil {
			return err
		}
		canvas, err := repo.CanvasProjectForUser(userID, req.CanvasID)
		if err != nil {
			return err
		}
		if err := imagePPTValidateCanvasCandidateNode(canvas.PayloadJSON, req.NodeID, req.ResourceID); err != nil {
			return err
		}
		resource, err := repo.ResourceForUserForUpdate(userID, req.ResourceID)
		if err != nil {
			return err
		}
		if resource.Status != "ready" || resource.Kind != "image" {
			return BadAuthRequest("仅支持已就绪的图片资源")
		}
		if !imagePPTCanvasCandidateAspectMatches(doc.AspectRatio, resource.Width, resource.Height) {
			return BadAuthRequest("图片与演示文稿画幅的宽高比偏差不得超过 1%")
		}
		candidate := model.ImagePPTVersion{
			UserID: userID, ProjectID: id, PageID: pageID,
			SourceCanvasID: req.CanvasID, SourceNodeID: req.NodeID, ResourceID: resource.ID,
			InputHash: state.InputHash, Width: resource.Width, Height: resource.Height,
		}
		versionID, err := repo.ImagePPTCanvasCandidateID(candidate)
		if errors.Is(err, gorm.ErrRecordNotFound) {
			if err := s.imagePPTQuota(repo, userID, 2*512, false); err != nil {
				return err
			}
			candidate.ID, candidate.CreatedAt = newID(), time.Now().UTC()
			versionID = candidate.ID
			if err := repo.InsertImagePPTVersion(&candidate); err != nil {
				return err
			}
			if err := repo.SetImagePPTResourceRefs(userID, id, "canvas-candidate:"+versionID, []string{resource.ID}); err != nil {
				return err
			}
		} else if err != nil {
			return err
		}
		result.VersionID = versionID
		result.Project, err = imagePPTProjectSnapshot(repo, row, doc)
		return err
	})
	if err != nil {
		return nil, imagePPTMapError(err)
	}
	return &result, nil
}

func imagePPTValidateCanvasCandidateNode(payload, nodeID, resourceID string) error {
	var doc struct {
		Nodes []struct {
			ID       string `json:"id"`
			Type     string `json:"type"`
			Metadata struct {
				StorageKey string `json:"storageKey"`
			} `json:"metadata"`
		} `json:"nodes"`
	}
	if err := json.Unmarshal([]byte(payload), &doc); err != nil {
		return err
	}
	found := false
	for _, node := range doc.Nodes {
		if node.ID != nodeID {
			continue
		}
		if found || node.Type != "image" || node.Metadata.StorageKey != "resource:"+resourceID {
			return imagePPTError("image_ppt_canvas_node_mismatch", "保存的画布节点不是指定图片，请保存画布后重试")
		}
		found = true
	}
	if !found {
		return kernel.NotFound("已保存的画布中不存在该节点")
	}
	return nil
}

func imagePPTCanvasCandidateAspectMatches(aspect string, width, height int) bool {
	if width <= 0 || height <= 0 {
		return false
	}
	var x, y float64
	switch aspect {
	case "16:9":
		x, y = 16, 9
	case "4:3":
		x, y = 4, 3
	case "9:16":
		x, y = 9, 16
	default:
		return false
	}
	a, b := float64(width)*y, float64(height)*x
	return 100*math.Abs(a-b) <= b
}
