import { SystemConfig, defaults } from 'src/dtos/config.dto.js';
import { SystemMetadataKey } from 'src/enum.js';
import { SystemConfigService } from 'src/services/system-config.service.js';
import { clearConfigCache } from 'src/utils/config.js';
import { mockEnvData } from 'test/repositories/config.repository.mock.js';
import { ServiceMocks, newTestService } from 'test/utils.js';

// inReveal: derived image presets (specs/2026-09-22-derived-image-presets-design.md)
describe('SystemConfigService with image.presets', () => {
  const landscape = { aspectRatio: '16:9', widths: [1600, 1280, 960, 640, 320] };
  const landscapeWithDefaults = { ...landscape, position: 'center', format: 'webp', quality: 80 };

  let sut: SystemConfigService;
  let mocks: ServiceMocks;

  beforeEach(() => {
    clearConfigCache();
    ({ sut, mocks } = newTestService(SystemConfigService));
  });

  const useConfigFile = (presets: unknown) => {
    mocks.config.getEnv.mockReturnValue(mockEnvData({ configFile: 'immich-config.json' }));
    mocks.systemMetadata.readFile.mockResolvedValue(JSON.stringify({ image: { presets } }));
  };

  it('has none by default, so a server without presets renders nothing extra', async () => {
    mocks.systemMetadata.get.mockResolvedValue({});

    const config = await sut.getAdminConfig();

    expect(config.image.presets).toEqual({});
  });

  it('fills in position, format and quality', async () => {
    mocks.systemMetadata.get.mockResolvedValue({ image: { presets: { landscape } } } as any);

    const config = await sut.getAdminConfig();

    expect(config.image.presets).toEqual({ landscape: landscapeWithDefaults });
  });

  it('takes them from an environment variable', async () => {
    mocks.config.getEnv.mockReturnValue(
      mockEnvData({ configOverrides: { IMMICH_CONFIG_IMAGE_PRESETS: JSON.stringify({ landscape }) } }),
    );

    const config = await sut.getAdminConfig();

    expect(config.image.presets).toEqual({ landscape: landscapeWithDefaults });
  });

  it('stores what an admin saves and removes a preset that is no longer there', async () => {
    let stored: unknown = {};
    mocks.systemMetadata.get.mockImplementation(() => Promise.resolve(structuredClone(stored)) as any);
    mocks.systemMetadata.set.mockImplementation((key, value) => {
      if (key === SystemMetadataKey.SystemConfig) {
        stored = structuredClone(value);
      }
      return Promise.resolve();
    });
    const config = structuredClone(defaults) as SystemConfig;
    config.image.presets = { landscape: landscapeWithDefaults, square: landscapeWithDefaults } as any;

    await sut.updateAdminConfig(structuredClone(config));
    expect(stored).toEqual({ image: { presets: config.image.presets } });

    delete config.image.presets.square;
    const result = await sut.updateAdminConfig(config);
    expect(result.image.presets).toEqual({ landscape: landscapeWithDefaults });
    expect(stored).toEqual({ image: { presets: { landscape: landscapeWithDefaults } } });
  });

  it.each([
    [
      'a malformed aspect ratio',
      { aspectRatio: '16x9', widths: [1600] },
      '[hero.aspectRatio] Aspect ratio must be W:H',
    ],
    [
      'a side of zero',
      { aspectRatio: '0:9', widths: [1600] },
      '[hero.aspectRatio] Aspect ratio sides must be positive',
    ],
    ['a width listed twice', { aspectRatio: '16:9', widths: [1600, 1600] }, '[hero.widths] Widths must be unique'],
    ['no widths', { aspectRatio: '16:9', widths: [] }, '[hero.widths] Too small'],
    ['a width over the limit', { aspectRatio: '16:9', widths: [8193] }, '[hero.widths.0] Too big'],
    ['an unknown position', { ...landscape, position: 'top' }, '[hero.position] Invalid option'],
  ])('rejects a preset with %s', async (_, preset, message) => {
    useConfigFile({ hero: preset });

    await expect(sut.getAdminConfig()).rejects.toThrow(message);
  });

  it('names the preset whose name does not fit in a URL', async () => {
    useConfigFile({ 'Blog Hero': landscape });

    await expect(sut.getAdminConfig()).rejects.toThrow(
      'Preset name "Blog Hero" must be a lowercase slug (a-z, 0-9, -), max 32 characters',
    );
  });
});
