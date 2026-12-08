package app

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"gorm.io/gorm"
	"yingce/backend/internal/kernel"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

const (
	ImagePPTCreationDraftStateMaxBytes = 2 << 20
	imagePPTCreationDraftAccountLimit  = 20
)

type ImagePPTCreationDraftRequest struct {
	Title    string          `json:"title"`
	State    json.RawMessage `json:"state"`
	Revision int64           `json:"revision"`
}

type ImagePPTCreationDraftSummary struct {
	ID        string    `json:"id"`
	Title     string    `json:"title"`
	Revision  int64     `json:"revision"`
	UpdatedAt time.Time `json:"updatedAt"`
}

type ImagePPTCreationDraftDetail struct {
	ImagePPTCreationDraftSummary
	State json.RawMessage `json:"state"`
}

func imagePPTCreationDraftSummary(row model.ImagePPTCreationDraft) ImagePPTCreationDraftSummary {
	return ImagePPTCreationDraftSummary{ID: row.ID, Title: row.Title, Revision: row.Revision, UpdatedAt: row.UpdatedAt.UTC()}
}

func imagePPTCreationDraftDetail(row model.ImagePPTCreationDraft) ImagePPTCreationDraftDetail {
	return ImagePPTCreationDraftDetail{ImagePPTCreationDraftSummary: imagePPTCreationDraftSummary(row), State: json.RawMessage(row.StateJSON)}
}

func imagePPTCreationDraftError(status int, reason kernel.ErrorReason, message string) error {
	return &kernel.AppError{Status: status, Code: status, Reason: reason, Message: message}
}

func mapImagePPTCreationDraftError(err error) error {
	switch {
	case errors.Is(err, gorm.ErrRecordNotFound):
		return imagePPTCreationDraftError(http.StatusNotFound, "image_ppt_draft_not_found", "创建草稿不存在")
	case errors.Is(err, repository.ErrImagePPTCreationDraftRevision):
		return imagePPTCreationDraftError(http.StatusConflict, "image_ppt_draft_revision_conflict", "创建草稿已更新，请刷新后重试")
	case errors.Is(err, repository.ErrImagePPTCreationDraftLimit):
		return imagePPTCreationDraftError(http.StatusConflict, "image_ppt_draft_limit_reached", "创建草稿已达到上限，请删除不需要的草稿")
	default:
		return err
	}
}

func validateImagePPTCreationDraft(req *ImagePPTCreationDraftRequest) error {
	req.Title = strings.TrimSpace(req.Title)
	if req.Title == "" || len(req.Title) > 240 || strings.ContainsRune(req.Title, 0) || !utf8.ValidString(req.Title) {
		return imagePPTCreationDraftError(http.StatusBadRequest, "image_ppt_draft_invalid", "创建草稿标题必须为 1–240 字节且不含空字符")
	}
	if len(req.State) > ImagePPTCreationDraftStateMaxBytes {
		return imagePPTCreationDraftError(http.StatusRequestEntityTooLarge, "image_ppt_draft_too_large", "创建草稿状态不能超过 2 MiB")
	}
	state := bytes.TrimSpace(req.State)
	if len(state) == 0 || state[0] != '{' || !utf8.Valid(state) || !json.Valid(state) {
		return imagePPTCreationDraftError(http.StatusBadRequest, "image_ppt_draft_invalid", "创建草稿状态必须是 JSON 对象")
	}
	req.State = state
	return nil
}

func (s *Service) ListImagePPTCreationDrafts(userID string) ([]ImagePPTCreationDraftSummary, error) {
	rows, err := s.repo.ListImagePPTCreationDrafts(userID, imagePPTCreationDraftAccountLimit)
	if err != nil {
		return nil, err
	}
	drafts := make([]ImagePPTCreationDraftSummary, 0, len(rows))
	for _, row := range rows {
		drafts = append(drafts, imagePPTCreationDraftSummary(row))
	}
	return drafts, nil
}

func (s *Service) CreateImagePPTCreationDraft(userID string, req ImagePPTCreationDraftRequest) (ImagePPTCreationDraftDetail, error) {
	if err := validateImagePPTCreationDraft(&req); err != nil {
		return ImagePPTCreationDraftDetail{}, err
	}
	row := model.ImagePPTCreationDraft{ID: kernel.NewID(), UserID: userID, Title: req.Title, Revision: 1, StateJSON: string(req.State)}
	err := s.repo.CreateImagePPTCreationDraft(&row, imagePPTCreationDraftAccountLimit)
	if err != nil {
		return ImagePPTCreationDraftDetail{}, mapImagePPTCreationDraftError(err)
	}
	return imagePPTCreationDraftDetail(row), nil
}

func (s *Service) ImagePPTCreationDraft(userID, id string) (ImagePPTCreationDraftDetail, error) {
	row, err := s.repo.ImagePPTCreationDraft(userID, id)
	if err != nil {
		return ImagePPTCreationDraftDetail{}, mapImagePPTCreationDraftError(err)
	}
	return imagePPTCreationDraftDetail(row), nil
}

func (s *Service) SaveImagePPTCreationDraft(userID, id string, req ImagePPTCreationDraftRequest) (ImagePPTCreationDraftDetail, error) {
	if req.Revision <= 0 {
		return ImagePPTCreationDraftDetail{}, imagePPTCreationDraftError(http.StatusBadRequest, "image_ppt_draft_invalid", "创建草稿修订号必须为正整数")
	}
	if err := validateImagePPTCreationDraft(&req); err != nil {
		return ImagePPTCreationDraftDetail{}, err
	}
	row, err := s.repo.UpdateImagePPTCreationDraft(model.ImagePPTCreationDraft{ID: id, UserID: userID, Title: req.Title, StateJSON: string(req.State)}, req.Revision)
	if err != nil {
		return ImagePPTCreationDraftDetail{}, mapImagePPTCreationDraftError(err)
	}
	return imagePPTCreationDraftDetail(row), nil
}

func (s *Service) DeleteImagePPTCreationDraft(userID, id string, revision int64) error {
	if revision <= 0 {
		return imagePPTCreationDraftError(http.StatusBadRequest, "image_ppt_draft_invalid", "创建草稿修订号必须为正整数")
	}
	return mapImagePPTCreationDraftError(s.repo.DeleteImagePPTCreationDraft(userID, id, revision))
}
