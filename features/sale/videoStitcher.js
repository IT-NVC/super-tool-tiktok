const fs = require('fs');
const path = require('path');
const ffmpeg = require('fluent-ffmpeg');
const ffmpegPath = require('ffmpeg-static');

if (ffmpegPath) {
  ffmpeg.setFfmpegPath(ffmpegPath);
}

class VideoStitcher {
  constructor(logger) {
    this.logger = logger || console.log;
  }

  // Duration of a video in seconds, read from what `ffmpeg -i` prints (ffmpeg-static ships no ffprobe); NaN if unknown
  getDuration(filePath) {
    return new Promise(resolve => {
      if (!ffmpegPath) return resolve(NaN);
      const { execFile } = require('child_process');
      execFile(ffmpegPath, ['-hide_banner', '-i', filePath], (err, stdout, stderr) => {
        const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(String(stderr));
        resolve(m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : NaN);
      });
    });
  }

  // How alike an image and a video's first frame are (SSIM 0..1, grey 144x256). An image-to-video clip that really
  // starts from the image scores ~0.7+; a clip whose first frame the AI drew again scores ~0.1-0.35. NaN if unknown.
  firstFrameSimilarity(imagePath, videoPath) {
    return new Promise(resolve => {
      if (!ffmpegPath) return resolve(NaN);
      const { execFile } = require('child_process');
      execFile(ffmpegPath, ['-hide_banner', '-i', imagePath, '-i', videoPath, '-filter_complex',
        '[0:v]scale=144:256,format=gray[a];[1:v]trim=end_frame=1,scale=144:256,format=gray[b];[a][b]ssim',
        '-f', 'null', '-'], (err, stdout, stderr) => {
        const m = /All:([0-9.]+)/.exec(String(stderr));
        resolve(m ? Number(m[1]) : NaN);
      });
    });
  }

  /**
   * Stitches exactly 3 clips into a final video.
   * Copies final video to output/_final/<slug>.mp4.
   * @param {Array<string>} clipPaths - Array of 3 clip file paths
   * @param {string} outputFilePath - Destination path: output/<slug>/<slug>_FINAL.mp4
   * @param {boolean} normalizeOutput - If true, scale to 1080x1920 at 30fps
   * @param {string} outputBaseDir - Root output directory (to copy to _final/)
   * @param {string} slug - Product slug
   */
  async stitchVideos(clipPaths, outputFilePath, normalizeOutput = false, outputBaseDir = null, slug = null) {
    this.logger(`[Video Stitcher] Bắt đầu xử lý ghép 3 video clips cho "${slug || path.basename(outputFilePath)}"...`);

    // Must have exactly 3 clips
    const expectedIndices = [1, 2, 3];
    const missing = [];
    for (const idx of expectedIndices) {
      const p = clipPaths[idx - 1];
      if (!p || !fs.existsSync(p) || fs.statSync(p).size === 0) {
        missing.push(`clip_0${idx}.mp4`);
      }
    }

    if (missing.length > 0) {
      const err = new Error(`Thiếu các clip sau để ghép: ${missing.join(', ')} (yêu cầu đủ cả 3 clip).`);
      this.logger(`[Video Stitcher] ❌ ${err.message}`);
      throw err;
    }

    outputFilePath = path.resolve(outputFilePath);
    clipPaths = clipPaths.map(p => path.resolve(p));

    const copyToFinalFolder = () => {
      try {
        if (outputBaseDir && slug && fs.existsSync(outputFilePath)) {
          const finalDir = path.join(outputBaseDir, '_final');
          if (!fs.existsSync(finalDir)) {
            fs.mkdirSync(finalDir, { recursive: true });
          }
          const finalDest = path.join(finalDir, `${slug}.mp4`);
          fs.copyFileSync(outputFilePath, finalDest);
          this.logger(`[Video Stitcher] ✓ Đã sao chép video hoàn chỉnh sang: output/_final/${slug}.mp4`);
        }
      } catch (e) {
        this.logger(`[Video Stitcher] Cảnh báo sao chép sang _final/: ${e.message}`);
      }
    };

    // Always re-encode. A stream copy (-c copy) glues clips made with different encoder settings, sizes
    // (672x1216 vs 720x1280) or audio formats (24kHz mono vs 48kHz stereo) into one stream that players and
    // TikTok freeze on at each join. Each clip is scaled to one size/fps, its audio resampled and cut to the
    // length of its picture, then joined with the concat filter.
    const infos = await Promise.all(clipPaths.map(p => this.probeClip(p)));
    const first = infos.find(i => i.width && i.height) || {};
    const even = n => Math.max(2, Math.round(n / 2) * 2);
    const W = normalizeOutput ? 1080 : even(first.width || 1080);
    const H = normalizeOutput ? 1920 : even(first.height || 1920);
    const FPS = normalizeOutput ? 30 : (first.fps || 30);
    const mode = normalizeOutput ? 'Chuẩn hóa' : 'Đồng bộ';
    this.logger(`[Video Stitcher] Đang ghép (${mode} ${W}x${H} ${FPS}fps, mã hóa lại để không đứng hình ở chỗ nối)...`);

    const parts = [];
    infos.forEach((info, i) => {
      const dur = info.videoDuration ? info.videoDuration.toFixed(3) : null;
      parts.push(`[${i}:v:0]scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${FPS},format=yuv420p,setpts=PTS-STARTPTS[v${i}]`);
      const trim = dur ? `,apad,atrim=0:${dur}` : '';
      parts.push(info.hasAudio
        ? `[${i}:a:0]aresample=48000:async=1,aformat=sample_fmts=fltp:channel_layouts=stereo${trim},asetpts=PTS-STARTPTS[a${i}]`
        : `anullsrc=r=48000:cl=stereo,atrim=0:${dur || 8},asetpts=PTS-STARTPTS[a${i}]`);
    });
    parts.push(`${infos.map((_, i) => `[v${i}][a${i}]`).join('')}concat=n=${infos.length}:v=1:a=1[outv][outa]`);

    return new Promise((resolve, reject) => {
      const cmd = ffmpeg();
      clipPaths.forEach(p => cmd.input(p));
      cmd
        .complexFilter(parts.join(';'))
        .outputOptions([
          '-map', '[outv]', '-map', '[outa]',
          '-c:v', 'libx264', '-preset', 'fast', '-crf', '20', '-pix_fmt', 'yuv420p',
          '-r', String(FPS), '-g', String(Math.round(FPS * 2)),
          '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2',
          '-movflags', '+faststart'
        ])
        .output(outputFilePath)
        .on('end', () => {
          this.logger(`[Video Stitcher] ✓ Ghép video thành công (${W}x${H} ${FPS}fps)!`);
          copyToFinalFolder();
          resolve(outputFilePath);
        })
        .on('error', (err) => {
          this.logger(`[Video Stitcher] ❌ Lỗi ghép video: ${err.message}`);
          reject(err);
        })
        .run();
    });
  }

  // Size, fps, audio presence and real picture length of a clip (the container length can run past the
  // last video frame, e.g. 10.00s container for 9.87s of picture)
  probeClip(filePath) {
    return new Promise(resolve => {
      const { execFile } = require('child_process');
      execFile(ffmpegPath, ['-hide_banner', '-stats', '-i', filePath, '-map', '0:v:0', '-c', 'copy', '-f', 'null', '-'],
        { maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
          const text = String(stderr);
          const video = /Stream #\S+.*Video:.*?(\d{2,5})x(\d{2,5})/.exec(text);
          const fps = /(\d+(?:\.\d+)?) fps/.exec(text);
          const times = [...text.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)];
          const last = times[times.length - 1];
          const container = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text);
          const secs = m => m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0;
          resolve({
            width: video ? Number(video[1]) : 0,
            height: video ? Number(video[2]) : 0,
            fps: fps ? Math.round(Number(fps[1]) * 1000) / 1000 : 0,
            hasAudio: /Stream #\S+.*Audio:/.test(text),
            videoDuration: secs(last) || secs(container)
          });
        });
    });
  }
}

module.exports = VideoStitcher;
