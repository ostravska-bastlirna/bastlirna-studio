import { enterVideoFullscreen } from '../video-fullscreen';

test('opens the existing video through the standard fullscreen API', async () => {
  let opened = '';
  await enterVideoFullscreen({
    async requestFullscreen() {
      opened = 'standard';
    },
    webkitEnterFullscreen() {
      opened = 'webkit';
    },
  });
  expect(opened).toBe('standard');
});

test('uses the native video fullscreen API on Safari without the standard API', async () => {
  let opened = false;
  await enterVideoFullscreen({
    webkitEnterFullscreen() {
      opened = true;
    },
  });
  expect(opened).toBe(true);
});

test('reports a denied fullscreen request to the player', async () => {
  await expect(
    enterVideoFullscreen({
      requestFullscreen: () => Promise.reject(new Error('denied')),
    }),
  ).rejects.toThrow('denied');
});

test('reports unsupported fullscreen so the player can offer the direct video link', async () => {
  await expect(enterVideoFullscreen({})).rejects.toThrow();
});
