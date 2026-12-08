package handler

import (
	"net/http"

	"yingce/backend/internal/service"

	"github.com/gin-gonic/gin"
)

const imagePPTUserKey = "image-ppt.user"

func RegisterImagePPTRoutes(api *gin.RouterGroup, svc *service.Service) {
	r := api.Group("/image-ppt")
	r.Use(func(c *gin.Context) {
		user, ok := requireEnabledPlugin(c, svc, service.PluginImagePPT)
		if !ok {
			c.Abort()
			return
		}
		c.Set(imagePPTUserKey, user.ID)
		c.Next()
	})
	registerImagePPTDraftRoutes(r.Group("/drafts"), svc)
	r = r.Group("/v1/projects")
	registerImagePPTAssetRoutes(r, svc)
	r.GET("", func(c *gin.Context) {
		projects, err := svc.ListImagePPTProjects(c.GetString(imagePPTUserKey))
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"projects": projects})
	})
	r.POST("", func(c *gin.Context) {
		var req service.ImagePPTDraft
		imagePPTBody(c, &req, func(userID string) (any, error) { return svc.CreateImagePPTProject(userID, req) })
	})
	r.GET("/:id", func(c *gin.Context) {
		project, err := svc.ImagePPTProjectDetail(c.GetString(imagePPTUserKey), c.Param("id"))
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, project)
	})
	r.PUT("/:id", func(c *gin.Context) {
		var req service.ImagePPTSaveRequest
		imagePPTBody(c, &req, func(userID string) (any, error) { return svc.SaveImagePPTProject(userID, c.Param("id"), req) })
	})
	r.POST("/:id/duplicate", func(c *gin.Context) {
		var req service.ImagePPTRevisionRequest
		imagePPTBody(c, &req, func(userID string) (any, error) {
			return svc.DuplicateImagePPTProject(userID, c.Param("id"), req.ExpectedRevision)
		})
	})
	r.DELETE("/:id", func(c *gin.Context) {
		var req service.ImagePPTRevisionRequest
		imagePPTBody(c, &req, func(userID string) (any, error) {
			err := svc.DeleteImagePPTProject(userID, c.Param("id"), req.ExpectedRevision)
			return gin.H{"deleted": true}, err
		})
	})
	r.POST("/:id/quotes", func(c *gin.Context) {
		var req service.ImagePPTQuoteRequest
		imagePPTBody(c, &req, func(userID string) (any, error) { return svc.QuoteImagePPTGeneration(userID, c.Param("id"), req) })
	})
	r.POST("/:id/generations", func(c *gin.Context) {
		var req service.ImagePPTGenerationRequest
		imagePPTBody(c, &req, func(userID string) (any, error) { return svc.StartImagePPTGeneration(userID, c.Param("id"), req) })
	})
	r.POST("/:id/pages/:pageId/adopt", func(c *gin.Context) {
		var req service.ImagePPTAdoptRequest
		imagePPTBody(c, &req, func(userID string) (any, error) {
			return svc.AdoptImagePPTVersion(userID, c.Param("id"), c.Param("pageId"), req)
		})
	})
	r.POST("/:id/adopt-candidates", func(c *gin.Context) {
		var req service.ImagePPTBatchAdoptRequest
		imagePPTBody(c, &req, func(userID string) (any, error) {
			return svc.AdoptImagePPTVersions(userID, c.Param("id"), req)
		})
	})
	r.POST("/:id/pages/:pageId/region-candidate", func(c *gin.Context) {
		var req service.ImagePPTRegionCandidateRequest
		imagePPTBody(c, &req, func(userID string) (any, error) {
			return svc.CreateImagePPTRegionCandidate(userID, c.Param("id"), c.Param("pageId"), req)
		})
	})
	r.POST("/:id/pages/:pageId/canvas-candidate", func(c *gin.Context) {
		var req service.ImagePPTCanvasCandidateRequest
		imagePPTBody(c, &req, func(userID string) (any, error) {
			return svc.CreateImagePPTCanvasCandidate(userID, c.Param("id"), c.Param("pageId"), req)
		})
	})
	r.POST("/:id/export-preflight", func(c *gin.Context) {
		var req service.ImagePPTExportRequest
		imagePPTBody(c, &req, func(userID string) (any, error) { return svc.PreflightImagePPTExport(userID, c.Param("id"), req) })
	})
	r.POST("/:id/export-manifest", func(c *gin.Context) {
		var req service.ImagePPTExportRequest
		imagePPTBody(c, &req, func(userID string) (any, error) { return svc.CreateImagePPTExportManifest(userID, c.Param("id"), req) })
	})
}
func imagePPTBody(c *gin.Context, req any, run func(string) (any, error)) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 3<<20)
	if err := c.ShouldBindJSON(req); err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	result, err := run(c.GetString(imagePPTUserKey))
	if err != nil {
		failService(c, err)
		return
	}
	ok(c, result)
}
