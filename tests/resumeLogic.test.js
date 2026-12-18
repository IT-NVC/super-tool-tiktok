const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { inspectProductDiskState } = require('../features/sale/resumeLogic');

test('inspectProductDiskState - detects states based on files on disk', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-test-'));
  const slug = 'ao-khoac-sp1';
  const prodDir = path.join(tmpDir, slug);
  const assetsDir = path.join(prodDir, 'assets');
  const rawClipsDir = path.join(prodDir, 'raw_clips');

  fs.mkdirSync(prodDir, { recursive: true });
  fs.mkdirSync(assetsDir, { recursive: true });
  fs.mkdirSync(rawClipsDir, { recursive: true });

  // 1. Initial empty state -> PENDING
  let state = inspectProductDiskState(tmpDir, slug);
  assert.equal(state.status, 'PENDING');
  assert.equal(state.nextStep, 'CONTENT');

  // 2. content.txt added -> CONTENT_DONE, nextStep IMAGE (the Flow image comes before the motion)
  fs.writeFileSync(path.join(prodDir, 'content.txt'), 'Json1: a\nJson2: b\nJson3: c');
  state = inspectProductDiskState(tmpDir, slug);
  assert.equal(state.status, 'CONTENT_DONE');
  assert.equal(state.nextStep, 'IMAGE');

  // 3. base_image.png added -> IMAGE_DONE, nextStep MOTION (motion is written with the Flow image)
  fs.writeFileSync(path.join(assetsDir, 'base_image.png'), 'pngdata');
  state = inspectProductDiskState(tmpDir, slug);
  assert.equal(state.status, 'IMAGE_DONE');
  assert.equal(state.nextStep, 'MOTION');

  // 4. motion.json added -> MOTION_DONE, nextStep VIDEO, missingClips [1, 2, 3]
  fs.writeFileSync(path.join(prodDir, 'motion.json'), '[{},{},{}]');
  state = inspectProductDiskState(tmpDir, slug);
  assert.equal(state.status, 'MOTION_DONE');
  assert.equal(state.nextStep, 'VIDEO');
  assert.deepEqual(state.missingClipIndices, [1, 2, 3]);

  // 5. clip 1 and clip 2 exist, clip 3 missing -> MOTION_DONE, missingClips [3]
  fs.writeFileSync(path.join(rawClipsDir, 'clip_01.mp4'), 'vid1');
  fs.writeFileSync(path.join(rawClipsDir, 'clip_02.mp4'), 'vid2');
  state = inspectProductDiskState(tmpDir, slug);
  assert.equal(state.status, 'MOTION_DONE');
  assert.deepEqual(state.missingClipIndices, [3]);

  // 6. all 3 clips exist -> VIDEO_DONE, nextStep STITCHING
  fs.writeFileSync(path.join(rawClipsDir, 'clip_03.mp4'), 'vid3');
  state = inspectProductDiskState(tmpDir, slug);
  assert.equal(state.status, 'VIDEO_DONE');
  assert.equal(state.nextStep, 'STITCHING');
  assert.deepEqual(state.missingClipIndices, []);

  // 7. final video exists -> COMPLETED, nextStep null
  fs.writeFileSync(path.join(prodDir, `${slug}_FINAL.mp4`), 'finalmp4');
  state = inspectProductDiskState(tmpDir, slug);
  assert.equal(state.status, 'COMPLETED');
  assert.equal(state.nextStep, null);
  assert.equal(state.progress, 100);

  // Cleanup
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
