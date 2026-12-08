package handler

import (
	"github.com/gin-gonic/gin"
	"yingce/backend/internal/service"
)

func registerImagePPTAssetRoutes(r *gin.RouterGroup, svc *service.Service) {
	r.GET("/:id/assets", func(c *gin.Context) {
		catalog, err := svc.ImagePPTAssetCatalog(c.GetString(imagePPTUserKey), c.Param("id"))
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("ETag", "\""+catalog.CatalogRevision+"\"")
		ok(c, catalog)
	})
	r.POST("/:id/assets", func(c *gin.Context) {
		var req service.ImagePPTCreateAssetRequest
		imagePPTBody(c, &req, func(userID string) (any, error) { return svc.CreateImagePPTAsset(userID, c.Param("id"), req) })
	})
	r.PATCH("/:id/assets/:assetId", func(c *gin.Context) {
		var req service.ImagePPTUpdateAssetRequest
		imagePPTBody(c, &req, func(userID string) (any, error) {
			return svc.UpdateImagePPTAsset(userID, c.Param("id"), c.Param("assetId"), req)
		})
	})
	r.POST("/:id/assets/:assetId/versions", func(c *gin.Context) {
		var req service.ImagePPTCreateAssetVersionRequest
		imagePPTBody(c, &req, func(userID string) (any, error) {
			return svc.CreateImagePPTAssetVersion(userID, c.Param("id"), c.Param("assetId"), req)
		})
	})
	r.POST("/:id/assets/:assetId/impact", func(c *gin.Context) {
		var req service.ImagePPTAssetApplyRequest
		imagePPTBody(c, &req, func(userID string) (any, error) {
			return svc.PreviewImagePPTAssetImpact(userID, c.Param("id"), c.Param("assetId"), req)
		})
	})
	r.POST("/:id/assets/:assetId/apply", func(c *gin.Context) {
		var req service.ImagePPTAssetApplyRequest
		imagePPTBody(c, &req, func(userID string) (any, error) {
			return svc.ApplyImagePPTAsset(userID, c.Param("id"), c.Param("assetId"), req)
		})
	})
}
