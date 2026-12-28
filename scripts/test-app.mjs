import { _electron } from 'playwright';

export async function launchTestApp(options) {
  if (!options.env?.GLEAM_DATA) {
    throw new Error('Tests require an isolated Gleam profile.');
  }
  const app = await _electron.launch({
    ...options,
    env: { ...options.env, GLEAM_TEST: '1' },
  });
  try {
    const page = await app.firstWindow();
    const hidden = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().every(
        (w) =>
          !w.isVisible() && !w.isFocused() && (process.platform === 'linux' || !w.isFocusable()),
      ),
    );
    if (!hidden) {
      throw new Error('Gleam tests require a hidden, unfocusable window.');
    }
    // Only the renderer receives focus. Keyboard tests must never activate the native window.
    const session = await page.context().newCDPSession(page);
    await session.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    return app;
  } catch (error) {
    await app.close();
    throw error;
  }
}
