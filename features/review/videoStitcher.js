const fs = require('fs');
const path = require('path');
const ffmpeg = require('fluent-ffmpeg');
const ffmpegPath = require('ffmpeg-static');

// Configure ffmpeg static binary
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

  /**
   * Merge the scene video clips into 1 continuous final video (e.g. 3 x 8s = 24s)
   * @param {Array<string>} clipPaths - Array of scene video file paths, in order
   * @param {string} outputFilePath - Path to save final video
   */
  async stitchVideos(clipPaths, outputFilePath) {
    this.logger(`[Video Stitcher] Bắt đầu ghép ${clipPaths.length} clips thành 1 video duy nhất...`);

    // Absolute paths: ffmpeg resolves the entries of a concat list relative to the list file itself, so relative paths
    // (e.g. output_dir "output") would point to output/<product>/output/<product>/...
    outputFilePath = path.resolve(outputFilePath);

    // Verify all input clips exist
    const validClips = clipPaths.map(p => path.resolve(p)).filter(p => fs.existsSync(p));
    if (validClips.length === 0) {
      throw new Error('Không có file clip nào tồn tại để ghép nối.');
    }

    // Create a temporary concat list file
    const tempDir = path.dirname(outputFilePath);
    const concatListPath = path.join(tempDir, `concat_${Date.now()}.txt`);

    // Format for ffmpeg concat demuxer (escaping backslashes for Windows)
    const fileContent = validClips
      .map(filePath => `file '${filePath.replace(/\\/g, '/')}'`)
      .join('\n');

    fs.writeFileSync(concatListPath, fileContent, 'utf8');

    return new Promise((resolve, reject) => {
      // First attempt fast stream copy
      ffmpeg()
        .input(concatListPath)
        .inputOptions(['-f', 'concat', '-safe', '0'])
        .outputOptions(['-c', 'copy'])
        .output(outputFilePath)
        .on('start', (commandLine) => {
          this.logger(`[Video Stitcher] Chạy lệnh FFmpeg ghép nối...`);
        })
        .on('end', () => {
          // Cleanup concat list
          try { fs.unlinkSync(concatListPath); } catch (e) {}
          this.logger(`[Video Stitcher] Ghép video thành công! Lưu tại: ${path.basename(outputFilePath)}`);
          resolve(outputFilePath);
        })
        .on('error', (err) => {
          this.logger(`[Video Stitcher] Thử lại bằng chế độ Re-encode tiêu chuẩn (1080x1920 30fps)...`);
          
          // Fallback: Re-encode with uniform parameters
          ffmpeg()
            .input(concatListPath)
            .inputOptions(['-f', 'concat', '-safe', '0'])
            .videoCodec('libx264')
            .audioCodec('aac')
            .outputOptions([
              '-preset fast',
              '-crf 22',
              '-pix_fmt yuv420p',
              '-movflags +faststart'
            ])
            .output(outputFilePath)
            .on('end', () => {
              try { fs.unlinkSync(concatListPath); } catch (e) {}
              this.logger(`[Video Stitcher] Ghép video hoàn tất (Re-encode chuẩn)!`);
              resolve(outputFilePath);
            })
            .on('error', (reencodeErr) => {
              try { fs.unlinkSync(concatListPath); } catch (e) {}
              this.logger(`[Video Stitcher] Lỗi ghép video: ${reencodeErr.message}`);
              reject(reencodeErr);
            })
            .run();
        })
        .run();
    });
  }

  // { duration, hasAudio } of a media file, from what `ffmpeg -i` prints
  probe(filePath) {
    return new Promise(resolve => {
      const { execFile } = require('child_process');
      execFile(ffmpegPath, ['-hide_banner', '-i', filePath], (err, stdout, stderr) => {
        const text = String(stderr);
        const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text);
        resolve({
          duration: m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : NaN,
          hasAudio: /Stream #.*Audio:/.test(text)
        });
      });
    });
  }

  /**
   * When the reviewer stops talking: the start of the silence that runs to the end of the clip (the video models finish
   * the line early and fill the rest with a frozen, posed smile). Returns the duration when there is no such silence.
   */
  speechEnd(filePath, duration) {
    return new Promise(resolve => {
      const { execFile } = require('child_process');
      execFile(ffmpegPath, ['-hide_banner', '-i', filePath, '-vn', '-af', `silencedetect=n=${SILENCE_DB}dB:d=0.4`, '-f', 'null', '-'],
        { maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
          const text = String(stderr);
          const starts = [...text.matchAll(/silence_start:\s*([\d.]+)/g)].map(m => Number(m[1]));
          const ends = [...text.matchAll(/silence_end:\s*([\d.]+)/g)].map(m => Number(m[1]));
          const last = starts[starts.length - 1];
          // The last silence counts only if it never ends (or ends at the very end of the clip)
          const open = last !== undefined && (ends.length < starts.length || ends[ends.length - 1] >= duration - 0.1);
          resolve(open ? last : duration);
        });
    });
  }

  runFfmpeg(args, label) {
    return new Promise((resolve, reject) => {
      const { execFile } = require('child_process');
      execFile(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { maxBuffer: 16 * 1024 * 1024 },
        (err, stdout, stderr) => {
          if (err) reject(new Error(`${label}: ${String(stderr || err.message).trim().slice(-600)}`));
          else resolve();
        });
    });
  }

  /**
   * B-roll fallback from a still image (when the B-roll video could not be made): a slow zoom-in, silent.
   * @param {string} imagePath - still image (the B-roll's start frame, or the product photo)
   * @param {number} seconds - length of the clip
   * @param {string} outputFilePath
   */
  async makeKenBurnsClip(imagePath, seconds, outputFilePath) {
    const frames = Math.max(1, Math.round(seconds * FPS));
    await this.runFfmpeg([
      '-loop', '1', '-i', path.resolve(imagePath), '-t', String(seconds),
      // The whole image stays visible (fitted on a blurred copy of itself), with only a gentle 6% zoom
      '-vf', `${fitOnBlur(W * 2, H * 2, 'kb')},` +
        `zoompan=z='min(1+0.06*on/${frames},1.06)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${W}x${H}:fps=${FPS},setsar=1`,
      '-an', '-c:v', 'libx264', '-preset', 'fast', '-crf', '20', '-pix_fmt', 'yuv420p', path.resolve(outputFilePath)
    ], 'Ken Burns B-roll');
    return outputFilePath;
  }

  /**
   * UGC edit like the reference videos (mau_video/): each scene keeps its own voice track for its whole length, and
   * a scene with a B-roll shows it over the voice in the middle of the scene:
   *   [reviewer ~1s] [B-roll cuts] [reviewer, punched in (zoomed) so the jump back reads as a cut] — voice continuous
   * Scenes without a B-roll are used as they are. Everything is re-encoded to 1080x1920 30fps.
   * @param {Array<string>} sceneClips - the scene videos in order (with voice)
   * @param {Object<number,string>} brolls - scene number (1-based) -> B-roll video path (silent or its audio dropped)
   * @param {string} outputFilePath
   */
  async composeUgc(sceneClips, brolls, outputFilePath) {
    outputFilePath = path.resolve(outputFilePath);
    const clips = sceneClips.map(p => path.resolve(p));
    const inputs = [];
    const filters = [];
    const parts = [];
    let next = 0;
    const addInput = file => { inputs.push('-i', file); return next++; };
    const norm = `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=${FPS}`;
    // Punch-in: 20% closer, cropped a little above the centre (the reviewer's face is in the upper half)
    const punch = `scale=${Math.round(W * PUNCH_IN / 2) * 2}:${Math.round(H * PUNCH_IN / 2) * 2},crop=${W}:${H}:(iw-${W})/2:(ih-${H})*0.35,setsar=1,fps=${FPS}`;
    let usedBrolls = 0;

    for (let i = 0; i < clips.length; i++) {
      const info = await this.probe(clips[i]);
      if (!(info.duration > 0)) throw new Error(`Không đọc được thời lượng video cảnh ${i + 1}: ${clips[i]}`);
      const a = addInput(clips[i]);
      // Cut the silent tail after the last word (kept short: 0.35s), but never below 70% of the scene
      let D = info.duration;
      if (info.hasAudio) {
        const end = await this.speechEnd(clips[i], D);
        const cut = Math.max(D * 0.7, Math.min(D, end + TAIL_AFTER_SPEECH));
        if (cut < D - 0.2) {
          this.logger(`[Video Stitcher] Cảnh ${i + 1}: cắt ${(D - cut).toFixed(1)}s im lặng ở cuối (người mẫu nói xong ở ${end.toFixed(1)}s).`);
          D = cut;
        }
      }
      const aud = `a${i}`;
      if (info.hasAudio) filters.push(`[${a}:a]aresample=44100,aformat=channel_layouts=stereo,atrim=0:${D.toFixed(3)},asetpts=PTS-STARTPTS[${aud}]`);
      else filters.push(`anullsrc=r=44100:cl=stereo,atrim=0:${D.toFixed(3)}[${aud}]`);

      const brollPath = brolls && brolls[i + 1] && fs.existsSync(brolls[i + 1]) ? path.resolve(brolls[i + 1]) : null;
      // Scene 1 (hook): the reviewer talks for 5s, then the B-roll runs to the end of the scene (at most 5s).
      // Other scenes: ~60% of the scene (6s of a 10s scene, ~4.8s of an 8s scene), after 1s of the reviewer, and at
      // least 1.5s of the reviewer again at the end
      const first = i === 0;
      const lead = first ? FIRST_SCENE_LEAD_SECONDS : BROLL_LEAD_SECONDS;
      const len = first
        ? Math.min(FIRST_SCENE_BROLL_SECONDS, D - lead)
        : Math.min(D * BROLL_SHARE, D - lead - 1.5);
      const hasTail = D - (lead + len) > 0.05;
      if (!brollPath || len < 2) {
        filters.push(`[${a}:v]${norm},trim=0:${D.toFixed(3)},setpts=PTS-STARTPTS[v${i}]`);
      } else {
        usedBrolls++;
        const b = addInput(brollPath);
        const bInfo = await this.probe(brollPath);
        // Skip the first frames of the B-roll (its still start frame), and hold its last frame if it is short
        const skip = bInfo.duration > len + 0.6 ? 0.4 : 0;
        if (hasTail) filters.push(`[${a}:v]split=2[s${i}a][s${i}b]`);
        else filters.push(`[${a}:v]null[s${i}a]`);
        filters.push(`[s${i}a]trim=0:${lead},setpts=PTS-STARTPTS,${norm}[p${i}a]`);
        // Fitted, not cropped: a square or landscape B-roll keeps the whole product in view (blurred fill around it)
        filters.push(`[${b}:v]trim=start=${skip},setpts=PTS-STARTPTS,${fitOnBlur(W, H, `fb${i}`)},setsar=1,fps=${FPS},tpad=stop_mode=clone:stop_duration=${len.toFixed(3)},trim=0:${len.toFixed(3)},setpts=PTS-STARTPTS[p${i}b]`);
        if (hasTail) {
          filters.push(`[s${i}b]trim=start=${(lead + len).toFixed(3)}:end=${D.toFixed(3)},setpts=PTS-STARTPTS,${punch}[p${i}c]`);
          filters.push(`[p${i}a][p${i}b][p${i}c]concat=n=3:v=1:a=0[v${i}]`);
        } else {
          filters.push(`[p${i}a][p${i}b]concat=n=2:v=1:a=0[v${i}]`);
        }
      }
      parts.push(`[v${i}][${aud}]`);
    }
    filters.push(`${parts.join('')}concat=n=${clips.length}:v=1:a=1[vout][aout]`);

    this.logger(`[Video Stitcher] Dựng video UGC: ${clips.length} cảnh, chèn ${usedBrolls} đoạn B-roll...`);
    await this.runFfmpeg([
      ...inputs,
      '-filter_complex', filters.join(';'),
      '-map', '[vout]', '-map', '[aout]',
      '-c:v', 'libx264', '-preset', 'fast', '-crf', '20', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart',
      outputFilePath
    ], 'Dựng video UGC');
    this.logger(`[Video Stitcher] Dựng video UGC xong! Lưu tại: ${path.basename(outputFilePath)}`);
    return outputFilePath;
  }
}

// Filter chain that fits a frame inside w x h without cropping, over a blurred, zoomed copy of itself
// (`tag` keeps the pad labels unique when several are used in one filter graph)
function fitOnBlur(w, h, tag) {
  return `split=2[${tag}_bg][${tag}_fg];[${tag}_bg]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},boxblur=20:2[${tag}_b];` +
    `[${tag}_fg]scale=${w}:${h}:force_original_aspect_ratio=decrease[${tag}_f];[${tag}_b][${tag}_f]overlay=(main_w-overlay_w)/2:(main_h-overlay_h)/2`;
}

// Silent tail trimming of composeUgc: below this level counts as silence; seconds kept after the last word
const SILENCE_DB = -35;
const TAIL_AFTER_SPEECH = 0.35;

// Output format and the B-roll timing of composeUgc (taken from the reference videos in mau_video/)
const W = 1080;
const H = 1920;
const FPS = 30;
const BROLL_LEAD_SECONDS = 1;
const BROLL_SHARE = 0.6;
// Scene 1 (hook): seconds of the reviewer before the B-roll, and the B-roll's length
const FIRST_SCENE_LEAD_SECONDS = 5;
const FIRST_SCENE_BROLL_SECONDS = 5;
const PUNCH_IN = 1.2;

module.exports = VideoStitcher;
