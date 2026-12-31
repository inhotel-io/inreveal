<script lang="ts">
  import SettingAccordion from '#lib/components/shared-components/settings/SettingAccordion.svelte';
  import SettingInputField from '#lib/components/shared-components/settings/SettingInputField.svelte';
  import SettingSourceHint from '#lib/components/shared-components/settings/SettingSourceHint.svelte';
  import { SettingInputFieldType } from '#lib/constants.ts';
  import { createAdminConfigField } from '#lib/queries/config-admin.query.ts';
  import { ImageFormat, ImagePresetPosition, type AdminConfigDto, type AdminConfigImagePresetDto } from '@immich/sdk';
  import { Button, Code, IconButton, Text } from '@immich/ui';
  import { mdiDelete, mdiPlus } from '@mdi/js';
  import { isEqual, omit } from 'lodash-es';
  import { t } from 'svelte-i18n';
  // the select lives beside the settings page it was written for; nothing in $lib exports one
  import SettingSelect from '../../../../routes/admin/system-settings/SettingSelect.svelte';

  // inReveal: the derived image presets of the image settings (specs/2026-09-22-derived-image-presets-design.md). The
  // checks here mirror the server's (server/src/gallery/dtos/image-preset.dto.ts).
  const NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;
  const ASPECT_RATIO_PATTERN = /^\d{1,4}:\d{1,4}$/;

  type Props = {
    configToEdit: AdminConfigDto;
    config: AdminConfigDto;
  };

  let { configToEdit = $bindable(), config }: Props = $props();

  const configField = createAdminConfigField(() => 'image.presets');
  const disabled = $derived(configField.isLocked);

  const presets = $derived(configToEdit.image.presets ?? {});
  // Sorting a fresh array: toSorted() is missing from the oldest supported browsers.
  const names = $derived(Object.keys(presets).sort());

  let newName = $state('');
  const isNewNameValid = $derived(NAME_PATTERN.test(newName) && !Object.hasOwn(presets, newName));

  const addPreset = () => {
    configToEdit.image.presets = {
      ...presets,
      [newName]: {
        aspectRatio: '16:9',
        widths: [1600, 1280, 960, 640, 320],
        position: ImagePresetPosition.Center,
        format: ImageFormat.Webp,
        quality: 80,
      },
    };
    newName = '';
  };

  const removePreset = (name: string) => {
    configToEdit.image.presets = omit(presets, name);
  };

  const isAspectRatioValid = (value: string) =>
    ASPECT_RATIO_PATTERN.test(value) && value.split(':').every((side) => Number(side) > 0);

  const parseWidths = (text: string) => {
    const widths = text
      .split(/[\s,;]+/)
      .map(Number)
      .filter((width) => Number.isSafeInteger(width) && width >= 16 && width <= 8192);
    return [...new Set(widths)];
  };

  // Widths are typed as text. What was typed stays in the field for as long as it means the widths in the config, so a
  // reset shows the saved ones again and a half-typed list never reaches the server.
  let widthsText = $state<Record<string, string>>({});
  const getWidthsText = (name: string) => {
    const text = widthsText[name];
    const { widths } = presets[name];
    return text !== undefined && isEqual(parseWidths(text), $state.snapshot(widths)) ? text : widths.join(', ');
  };
  const setWidthsText = (name: string, text: string) => {
    widthsText[name] = text;
    presets[name].widths = parseWidths(text);
  };

  const isEdited = (name: string, field: keyof AdminConfigImagePresetDto) =>
    !isEqual($state.snapshot(presets[name][field]), config.image.presets?.[name]?.[field]);
</script>

<SettingAccordion
  key="derived-image-presets"
  title={$t('admin.image_presets_title')}
  subtitle={$t('admin.image_presets_description')}
>
  <Text size="small" color="muted" class="mb-2">
    {$t('admin.image_presets_usage')}
    <Code>/api/assets/&lbrace;id&rbrace;/thumbnail?preset=&lbrace;name&rbrace;&amp;width=&lbrace;px&rbrace;</Code>
  </Text>
  <SettingSourceHint field={configField.field} />

  {#if names.length === 0}
    <Text class="py-4" color="muted">{$t('admin.image_presets_empty')}</Text>
  {/if}

  {#each names as name (name)}
    {const preset = $derived(presets[name])}
    <div
      class="mt-4 rounded-2xl border border-gray-200 bg-slate-50 p-4 dark:border-gray-800 dark:bg-gray-900"
      data-testid="image-preset-{name}"
    >
      <div class="flex items-center justify-between gap-3">
        <Text fontWeight="medium" class="truncate">{name}</Text>
        <IconButton
          shape="round"
          color="secondary"
          variant="ghost"
          icon={mdiDelete}
          size="small"
          onclick={() => removePreset(name)}
          aria-label={$t('admin.image_preset_remove', { values: { name } })}
          {disabled}
        />
      </div>

      <SettingInputField
        inputType={SettingInputFieldType.TEXT}
        label={$t('admin.image_preset_aspect_ratio')}
        description={$t('admin.image_preset_aspect_ratio_description')}
        bind:value={preset.aspectRatio}
        required
        isEdited={isEdited(name, 'aspectRatio')}
        {disabled}
      />
      {#if !isAspectRatioValid(preset.aspectRatio)}
        <Text size="tiny" color="danger">{$t('admin.image_preset_aspect_ratio_invalid')}</Text>
      {/if}

      <SettingInputField
        inputType={SettingInputFieldType.TEXT}
        label={$t('admin.image_preset_widths')}
        description={$t('admin.image_preset_widths_description')}
        bind:value={() => getWidthsText(name), (text = '') => setWidthsText(name, text)}
        required
        isEdited={isEdited(name, 'widths')}
        {disabled}
      />
      {#if preset.widths.length === 0}
        <Text size="tiny" color="danger">{$t('admin.image_preset_widths_invalid')}</Text>
      {/if}

      <SettingSelect
        label={$t('admin.image_preset_position')}
        desc={$t('admin.image_preset_position_description')}
        bind:value={preset.position}
        options={[
          { value: ImagePresetPosition.Center, text: $t('admin.image_preset_position_center') },
          { value: ImagePresetPosition.Attention, text: $t('admin.image_preset_position_attention') },
          { value: ImagePresetPosition.Entropy, text: $t('admin.image_preset_position_entropy') },
        ]}
        name="position-{name}"
        isEdited={isEdited(name, 'position')}
        {disabled}
      />

      <SettingSelect
        label={$t('admin.image_format')}
        desc={$t('admin.image_format_description')}
        bind:value={preset.format}
        options={[
          { value: ImageFormat.Jpeg, text: 'JPEG' },
          { value: ImageFormat.Jxl, text: 'JPEG XL' },
          { value: ImageFormat.Webp, text: 'WebP' },
        ]}
        name="format-{name}"
        isEdited={isEdited(name, 'format')}
        {disabled}
      />

      <SettingInputField
        inputType={SettingInputFieldType.NUMBER}
        min={1}
        max={100}
        label={$t('admin.image_quality')}
        description={$t('admin.image_preset_quality_description')}
        bind:value={preset.quality}
        required
        isEdited={isEdited(name, 'quality')}
        {disabled}
      />
    </div>
  {/each}

  <div class="mt-4 flex items-end gap-2">
    <div class="flex-1">
      <SettingInputField
        inputType={SettingInputFieldType.TEXT}
        label={$t('admin.image_preset_name')}
        description={$t('admin.image_preset_name_description')}
        bind:value={newName}
        {disabled}
      />
    </div>
    <Button shape="round" size="small" leadingIcon={mdiPlus} onclick={addPreset} disabled={disabled || !isNewNameValid}>
      {$t('admin.image_preset_add')}
    </Button>
  </div>
  {#if newName.length > 0 && !isNewNameValid}
    <Text size="tiny" color="danger">{$t('admin.image_preset_name_invalid')}</Text>
  {/if}
</SettingAccordion>
