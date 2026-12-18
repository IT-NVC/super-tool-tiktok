const fs = require('fs');
const path = require('path');

/**
 * Checks existing disk outputs for a product to determine resume state
 */
function inspectProductDiskState(outputBaseDir, slug) {
  const productDir = path.join(outputBaseDir, slug);
  const assetsDir = path.join(productDir, 'assets');
  const rawClipsDir = path.join(productDir, 'raw_clips');

  const contentFile = path.join(productDir, 'content.txt');
  const motionFile = path.join(productDir, 'motion.json');
  const baseImageFile = path.join(assetsDir, 'base_image.png');
  const finalVideoFile = path.join(productDir, `${slug}_FINAL.mp4`);

  const hasContent = fs.existsSync(contentFile) && fs.statSync(contentFile).size > 0;
  const hasMotion = fs.existsSync(motionFile) && fs.statSync(motionFile).size > 0;
  const hasBaseImage = fs.existsSync(baseImageFile) && fs.statSync(baseImageFile).size > 0;
  const hasFinalVideo = fs.existsSync(finalVideoFile) && fs.statSync(finalVideoFile).size > 0;

  const existingClips = [];
  const missingClipIndices = [];

  for (let i = 1; i <= 3; i++) {
    const clipFile = path.join(rawClipsDir, `clip_0${i}.mp4`);
    if (fs.existsSync(clipFile) && fs.statSync(clipFile).size > 0) {
      existingClips.push(clipFile);
    } else {
      missingClipIndices.push(i);
    }
  }

  let status = 'PENDING';
  let nextStep = 'CONTENT';
  let progress = 0;

  if (hasFinalVideo) {
    status = 'COMPLETED';
    nextStep = null;
    progress = 100;
  } else if (hasBaseImage && hasMotion && missingClipIndices.length === 0) {
    status = 'VIDEO_DONE';
    nextStep = 'STITCHING';
    progress = 85;
  } else if (hasBaseImage && hasMotion) {
    // Step order: content -> image (Flow) -> motion (ChatGPT, with the Flow image) -> video -> stitch
    status = 'MOTION_DONE';
    nextStep = 'VIDEO';
    progress = 55;
  } else if (hasBaseImage) {
    status = 'IMAGE_DONE';
    nextStep = 'MOTION';
    progress = 40;
  } else if (hasContent) {
    // motion.json without an image only happens for output of the old order (motion before image); it is kept
    status = 'CONTENT_DONE';
    nextStep = 'IMAGE';
    progress = 20;
  }

  return {
    productDir,
    hasContent,
    hasMotion,
    hasBaseImage,
    hasFinalVideo,
    existingClips,
    missingClipIndices,
    status,
    nextStep,
    progress,
    contentFile: hasContent ? contentFile : null,
    motionFile: hasMotion ? motionFile : null,
    baseImageFile: hasBaseImage ? baseImageFile : null,
    finalVideoFile: hasFinalVideo ? finalVideoFile : null
  };
}

module.exports = {
  inspectProductDiskState
};
