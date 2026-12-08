package handler

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
	"yingce/backend/internal/service"
)

func registerImagePPTDraftRoutes(r *gin.RouterGroup, svc *service.Service) {
	r.Use(func(c *gin.Context) { c.Header("Cache-Control", "no-store") })
	r.GET("", func(c *gin.Context) {
		drafts, err := svc.ListImagePPTCreationDrafts(c.GetString(imagePPTUserKey))
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"drafts": drafts})
	})
	r.POST("", func(c *gin.Context) {
		imagePPTDraftBody(c, func(req service.ImagePPTCreationDraftRequest) (any, error) {
			return svc.CreateImagePPTCreationDraft(c.GetString(imagePPTUserKey), req)
		})
	})
	r.GET("/:id", func(c *gin.Context) {
		draft, err := svc.ImagePPTCreationDraft(c.GetString(imagePPTUserKey), c.Param("id"))
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, draft)
	})
	r.PUT("/:id", func(c *gin.Context) {
		imagePPTDraftBody(c, func(req service.ImagePPTCreationDraftRequest) (any, error) {
			return svc.SaveImagePPTCreationDraft(c.GetString(imagePPTUserKey), c.Param("id"), req)
		})
	})
	r.DELETE("/:id", func(c *gin.Context) {
		values, _ := c.GetQueryArray("revision")
		var revision int64
		if len(values) == 1 {
			if value, err := strconv.ParseInt(values[0], 10, 64); err == nil {
				revision = value
			}
		}
		if err := svc.DeleteImagePPTCreationDraft(c.GetString(imagePPTUserKey), c.Param("id"), revision); err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"deleted": true})
	})
}

func imagePPTDraftBody(c *gin.Context, run func(service.ImagePPTCreationDraftRequest) (any, error)) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, service.ImagePPTCreationDraftStateMaxBytes+(4<<10))
	decoder := json.NewDecoder(c.Request.Body)
	var req service.ImagePPTCreationDraftRequest
	err := decoder.Decode(&req)
	if err == nil {
		if _, err = decoder.Token(); err == io.EOF {
			result, serviceErr := run(req)
			if serviceErr != nil {
				failService(c, serviceErr)
				return
			}
			ok(c, result)
			return
		}
	}
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		writeFailure(c, http.StatusRequestEntityTooLarge, http.StatusRequestEntityTooLarge, "image_ppt_draft_too_large", "创建草稿状态不能超过 2 MiB")
		return
	}
	writeFailure(c, http.StatusBadRequest, http.StatusBadRequest, "image_ppt_draft_invalid", "创建草稿请求必须是有效的 JSON 对象")
}
