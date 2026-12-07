/**
 * ImageBB Upload Utility
 *
 * Uploads images to ImageBB hosting service and returns the hosted URL
 *
 * Features:
 * - Supports base64 image upload
 * - Supports file buffer upload
 * - Returns direct URL, thumbnail URL, and image info
 * - Error handling with detailed messages
 */

const axios = require("axios");
const FormData = require("form-data");
const objectStorage = require("./objectStorage");

/**
 * Upload image to ImageBB
 * @param {Buffer|String} imageData - Image buffer or base64 string
 * @param {String} fileName - Original filename
 * @returns {Promise<Object>} Image URLs and metadata
 */
const uploadToImageBB = async (imageData, fileName = "image", folder = "images") => {
  // When Contabo Object Storage is configured, images go there instead of ImgBB
  if (objectStorage.enabled) {
    const buffer = Buffer.isBuffer(imageData)
      ? imageData
      : Buffer.from(String(imageData || "").replace(/^data:image\/\w+;base64,/, ""), "base64");
    return objectStorage.uploadImage(buffer, fileName, folder);
  }

  try {
    const apiKey = process.env.IMAGEBB_API_KEY;

    if (!apiKey) {
      console.error("❌ IMAGEBB_API_KEY environment variable check:");
      console.error("   - process.env.IMAGEBB_API_KEY:", process.env.IMAGEBB_API_KEY);
      console.error("   - Type:", typeof process.env.IMAGEBB_API_KEY);
      console.error("   - Available env vars starting with IMAGE:", 
        Object.keys(process.env).filter(k => k.includes('IMAGE')));
      
      throw new Error(
        "IMAGEBB_API_KEY is not configured in environment variables. " +
        "Please add IMAGEBB_API_KEY=your_api_key to your .env file in the backend folder and restart the server."
      );
    }

    // Validate image data
    if (!imageData) {
      throw new Error("No image data provided");
    }

    // Convert buffer to base64 if needed
    let base64Image;
    if (Buffer.isBuffer(imageData)) {
      if (imageData.length === 0) {
        throw new Error("Image buffer is empty");
      }
      base64Image = imageData.toString("base64");
    } else if (typeof imageData === "string") {
      // If already base64, use it directly
      // Remove data URL prefix if present (data:image/...;base64,)
      base64Image = imageData.replace(/^data:image\/\w+;base64,/, "");
    } else {
      throw new Error("Invalid image data format");
    }

    // Create form data
    const formData = new FormData();
    formData.append("key", apiKey);
    formData.append("image", base64Image);

    console.log(`📤 Uploading image to ImageBB (${base64Image.length} bytes base64)...`);

    // Upload to ImageBB
    const response = await axios.post(
      "https://api.imgbb.com/1/upload",
      formData,
      {
        headers: {
          ...formData.getHeaders(),
        },
        maxContentLength: Infinity,
        maxBodyLength: Infinity,
        timeout: 30000, // 30 second timeout
      }
    );

    if (response.data && response.data.success) {
      return {
        success: true,
        url: response.data.data.url, // Full size URL
        displayUrl: response.data.data.display_url, // Display URL
        thumbUrl: response.data.data.thumb.url, // Thumbnail URL
        deleteUrl: response.data.data.delete_url, // Delete URL (save this if you want to delete later)
        imageInfo: {
          width: response.data.data.width,
          height: response.data.data.height,
          size: response.data.data.size,
          extension: response.data.data.image.extension,
          filename: response.data.data.image.filename,
        },
      };
    } else {
      throw new Error("ImageBB upload failed: No success response");
    }
  } catch (error) {
    console.error("❌ ImageBB upload error:", error.message);
    
    // Log more details for debugging
    if (error.response) {
      console.error("ImageBB API Response:", {
        status: error.response.status,
        statusText: error.response.statusText,
        data: error.response.data,
      });
      
      const errorMessage = error.response.data?.error?.message || 
                          error.response.data?.error?.title ||
                          error.response.statusText ||
                          "Unknown error from ImageBB API";
      
      throw new Error(`ImageBB upload failed: ${errorMessage}`);
    }
    
    if (error.request) {
      console.error("No response received from ImageBB API");
      throw new Error("Failed to connect to ImageBB service. Please check your internet connection.");
    }

    throw new Error(`Failed to upload image to ImageBB: ${error.message}`);
  }
};

/**
 * Delete image from ImageBB (if delete URL is available)
 * Note: ImageBB doesn't provide a direct API to delete images using the API key
 * Images are automatically deleted after inactivity based on your ImageBB account settings
 */
const deleteFromImageBB = async (deleteUrl) => {
  try {
    if (!deleteUrl) {
      console.warn("No delete URL provided for ImageBB image");
      return { success: false, message: "No delete URL available" };
    }

    // ImageBB delete URLs are direct links, just access them
    await axios.get(deleteUrl);

    return { success: true, message: "Image deleted successfully" };
  } catch (error) {
    console.error("ImageBB delete error:", error.message);
    return { success: false, message: error.message };
  }
};

module.exports = {
  uploadToImageBB,
  deleteFromImageBB,
};
