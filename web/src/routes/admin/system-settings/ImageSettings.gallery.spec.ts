import TestWrapper from '#lib/components/TestWrapper.svelte';
import { Colorspace, ImageEffort, ImageFormat, ImagePresetPosition, type AdminConfigDto } from '@immich/sdk';
import type { Component } from 'svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import ImageSettings from './ImageSettings.svelte';

// inReveal: derived image presets (specs/2026-09-22-derived-image-presets-design.md)

type Presets = NonNullable<AdminConfigDto['image']['presets']>;

const makeConfig = (presets: Presets = {}) =>
  ({
    image: {
      thumbnail: { format: ImageFormat.Webp, size: 360, quality: 80, progressive: false, effort: ImageEffort.Medium },
      preview: { format: ImageFormat.Jpeg, size: 1440, quality: 80, progressive: false, effort: ImageEffort.Medium },
      fullsize: {
        enabled: false,
        format: ImageFormat.Jpeg,
        quality: 80,
        progressive: false,
        effort: ImageEffort.Medium,
      },
      colorspace: Colorspace.P3,
      extractEmbedded: false,
      presets,
    },
  }) as AdminConfigDto;

const landscape = {
  aspectRatio: '16:9',
  widths: [1600, 1280, 960, 640, 320],
  position: ImagePresetPosition.Center,
  format: ImageFormat.Webp,
  quality: 80,
};

const mocks = vi.hoisted(() => ({
  config: {} as AdminConfigDto,
  defaults: {} as AdminConfigDto,
  saveConfig: vi.fn(),
}));

// Settings locked by the config file or an environment variable (per-setting config locks).
const lockedKeys = vi.hoisted(() => new Set<string>());
vi.mock(import('#lib/queries/config-admin.query.js'), async (importOriginal) => ({
  ...(await importOriginal()),
  createAdminConfigField: ((key: () => string | undefined) => ({
    field: undefined,
    get isLocked() {
      const name = key();
      return name !== undefined && lockedKeys.has(name);
    },
  })) as never,
}));

vi.mock(import('#lib/queries/client.js'), async (importOriginal) => ({
  ...(await importOriginal()),
  createPreloadedQuery: ((optionsFn: () => { queryKey: readonly unknown[] }) => ({
    get data() {
      return optionsFn().queryKey.includes('defaults') ? mocks.defaults : mocks.config;
    },
  })) as never,
}));

vi.mock(import('@tanstack/svelte-query'), async (importOriginal) => ({
  ...(await importOriginal()),
  createMutation: (() => ({ mutate: mocks.saveConfig, isPending: false })) as never,
}));

// SettingAccordion drives open/close through accordionManager (which navigates via goto); every section renders open.
vi.mock(import('#lib/managers/accordion-manager.svelte.js'), () => ({
  accordionManager: { isOpen: () => true, open: vi.fn(), close: vi.fn() } as never,
}));

describe('ImageSettings with derived image presets', () => {
  const renderConfig = async (config: AdminConfigDto) => {
    mocks.config = config;
    await render(TestWrapper as Component<{ component: typeof ImageSettings; componentProps: object }>, {
      component: ImageSettings,
      componentProps: {},
    });
  };
  const renderPresets = (presets: Presets = {}) => renderConfig(makeConfig(presets));

  const card = (name: string) => page.getByTestId(`image-preset-${name}`);
  const nameInput = () => page.getByLabelText('admin.image_preset_name', { exact: true });
  const addButton = () => page.getByRole('button', { name: 'admin.image_preset_add', exact: true });
  const save = () => page.getByRole('button', { name: 'save', exact: true }).click();

  beforeEach(() => {
    vi.clearAllMocks();
    lockedKeys.clear();
    mocks.defaults = makeConfig();
  });

  it('says so when no presets are configured', async () => {
    await renderPresets();

    await expect.element(page.getByText('admin.image_presets_empty', { exact: true })).toBeVisible();
    await expect.element(addButton()).toBeDisabled();
  });

  it('copes with a server that sends no presets at all', async () => {
    const config = makeConfig();
    delete config.image.presets;
    await renderConfig(config);

    await expect.element(page.getByText('admin.image_presets_empty', { exact: true })).toBeVisible();
  });

  it('shows a configured preset with its settings', async () => {
    await renderPresets({ landscape });

    const preset = card('landscape');
    await expect.element(preset.getByText('landscape', { exact: true })).toBeVisible();
    await expect.element(preset.getByLabelText('admin.image_preset_aspect_ratio')).toHaveValue('16:9');
    await expect.element(preset.getByLabelText('admin.image_preset_widths')).toHaveValue('1600, 1280, 960, 640, 320');
    await expect.element(preset.getByLabelText('admin.image_preset_position')).toHaveValue('center');
    await expect.element(preset.getByLabelText('admin.image_format')).toHaveValue('webp');
    await expect.element(preset.getByLabelText('admin.image_quality')).toHaveValue(80);
    await expect.element(preset.getByText('unsaved_change')).not.toBeInTheDocument();
    await expect.element(page.getByText('admin.image_presets_empty', { exact: true })).not.toBeInTheDocument();
  });

  it('adds a preset with sensible defaults and saves it', async () => {
    await renderPresets();

    await nameInput().fill('square');
    await addButton().click();
    await expect.element(card('square').getByLabelText('admin.image_preset_aspect_ratio')).toHaveValue('16:9');
    await expect.element(nameInput()).toHaveValue('');

    await save();
    expect(mocks.saveConfig).toHaveBeenCalledExactlyOnceWith({
      image: { ...makeConfig().image, presets: { square: landscape } },
    });
  });

  it('refuses a name that does not fit in a URL or is taken', async () => {
    await renderPresets({ landscape });

    await nameInput().fill('Blog Hero');
    await expect.element(addButton()).toBeDisabled();
    await expect.element(page.getByText('admin.image_preset_name_invalid', { exact: true })).toBeVisible();

    await nameInput().fill('landscape');
    await expect.element(addButton()).toBeDisabled();

    await nameInput().fill('portrait');
    await expect.element(addButton()).toBeEnabled();
  });

  it('reads the widths from what was typed, without junk and duplicates', async () => {
    await renderPresets({ landscape });

    const widths = card('landscape').getByLabelText('admin.image_preset_widths');
    await widths.fill('1600, abc, 1600; 800 8');
    // the text stays as typed; only what it means goes to the server
    await expect.element(widths).toHaveValue('1600, abc, 1600; 800 8');
    await expect.element(card('landscape').getByText('unsaved_change')).toBeVisible();

    await save();
    expect(mocks.saveConfig).toHaveBeenCalledExactlyOnceWith({
      image: { ...makeConfig().image, presets: { landscape: { ...landscape, widths: [1600, 800] } } },
    });
  });

  it('points out a malformed aspect ratio and an empty width list', async () => {
    await renderPresets({ landscape });

    const aspectRatio = card('landscape').getByLabelText('admin.image_preset_aspect_ratio');
    const error = card('landscape').getByText('admin.image_preset_aspect_ratio_invalid', { exact: true });
    await expect.element(error).not.toBeInTheDocument();
    for (const value of ['16x9', '0:9']) {
      await aspectRatio.fill(value);
      await expect.element(error).toBeVisible();
    }

    await card('landscape').getByLabelText('admin.image_preset_widths').fill('');
    await expect
      .element(card('landscape').getByText('admin.image_preset_widths_invalid', { exact: true }))
      .toBeVisible();
  });

  it('removes a preset', async () => {
    await renderPresets({ landscape });

    await page.getByRole('button', { name: 'admin.image_preset_remove' }).click();
    await expect.element(card('landscape')).not.toBeInTheDocument();
    await expect.element(page.getByText('admin.image_presets_empty', { exact: true })).toBeVisible();

    await save();
    expect(mocks.saveConfig).toHaveBeenCalledExactlyOnceWith({ image: makeConfig().image });
  });

  it('shows the saved presets again after a reset', async () => {
    await renderPresets({ landscape });

    const widths = card('landscape').getByLabelText('admin.image_preset_widths');
    await widths.fill('640');
    await nameInput().fill('square');
    await addButton().click();
    await page.getByRole('button', { name: 'reset', exact: true }).click();

    await expect.element(widths).toHaveValue('1600, 1280, 960, 640, 320');
    await expect.element(card('square')).not.toBeInTheDocument();
  });

  it('cannot be edited when the config file or an environment variable sets the presets', async () => {
    lockedKeys.add('image.presets');
    await renderPresets({ landscape });

    await expect.element(page.getByRole('button', { name: 'admin.image_preset_remove' })).toBeDisabled();
    await expect.element(card('landscape').getByLabelText('admin.image_preset_widths')).toBeDisabled();
    await expect.element(card('landscape').getByLabelText('admin.image_preset_position')).toBeDisabled();
    await expect.element(nameInput()).toBeDisabled();
  });
});
