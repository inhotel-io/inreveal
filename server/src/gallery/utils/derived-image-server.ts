import { NotFoundException } from '@nestjs/common';
import AsyncLock from 'async-lock';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { StorageCore } from 'src/cores/storage.core.js';
import type { AssetMediaOptionsDto } from 'src/dtos/asset-media.dto.js';
import { AuthDto, isMetadataHidden } from 'src/dtos/auth.dto.js';
import { SystemConfig } from 'src/dtos/config.dto.js';
import { CacheControl, JobName, StorageFolder } from 'src/enum.js';
import type { DerivedImageRepository } from 'src/gallery/repositories/derived-image.repository.js';
import { writeAtomically } from 'src/gallery/utils/atomic-write.js';
import type { BackendMediaServer } from 'src/gallery/utils/backend-media-server.js';
import {
  resolveImagePreset,
  selectDerivedImageSource,
  type ResolvedImagePreset,
} from 'src/gallery/utils/image-preset.js';
import { getRelativeNestedPath } from 'src/gallery/utils/storage-keys.js';
import type { JobRepository } from 'src/repositories/job.repository.js';
import type { LoggingRepository } from 'src/repositories/logging.repository.js';
import type { MediaRepository } from 'src/repositories/media.repository.js';
import type { StorageRepository } from 'src/repositories/storage.repository.js';
import { ImmichMediaResponse, getFileNameWithoutExtension, getFilenameExtension } from 'src/utils/file.js';
import { mimeTypes } from 'src/utils/mime-types.js';

type DerivedImageAsset = NonNullable<Awaited<ReturnType<DerivedImageRepository['getAsset']>>>;

type DerivedImageServerDependencies = {
  backendMedia: BackendMediaServer;
  derivedImageRepository: DerivedImageRepository;
  jobRepository: JobRepository;
  logger: LoggingRepository;
  mediaRepository: MediaRepository;
  storageRepository: StorageRepository;
  getConfig: (options: { withCache: boolean }) => Promise<SystemConfig>;
};

/**
inReveal: answers `GET /assets/:id/thumbnail?preset=<name>&width=<px>` (specs/2026-09-22-derived-image-presets-design.md).
A plain class built once per service, as BackendMediaServer is. The first request for a variant renders it at exactly
the preset's size, stores it on the write backend and records it; later ones are served from there. Only the
(preset, width) pairs in the config are ever rendered, which bounds what an asset can take up.
*/
export class DerivedImageServer {
  // Requests that arrive while a variant is being rendered wait for it instead of rendering it again.
  private lock = new AsyncLock({ maxPending: Infinity });

  constructor(private deps: DerivedImageServerDependencies) {}

  /** The caller has checked that `auth` may view the asset. */
  async view(
    auth: AuthDto,
    id: string,
    dto: Pick<AssetMediaOptionsDto, 'preset' | 'width'>,
    isEdited: boolean,
  ): Promise<ImmichMediaResponse> {
    const { backendMedia, derivedImageRepository } = this.deps;
    const config = await this.deps.getConfig({ withCache: true });
    const resolved = resolveImagePreset(config.image.presets, dto.preset, dto.width);

    const asset = await derivedImageRepository.getAsset(id);
    if (!asset) {
      throw new NotFoundException('Asset not found');
    }

    const { name, width } = resolved;
    const getCached = async () => {
      const cached = await derivedImageRepository.get({ assetId: id, preset: name, width, isEdited });
      return cached?.path;
    };
    const path =
      (await getCached()) ??
      (await this.lock.acquire(
        [id, name, width, isEdited].join(':'),
        async () => (await getCached()) ?? (await this.render(asset, resolved, isEdited, config)),
      ));

    const fileNameBase = isMetadataHidden(auth) ? id : getFileNameWithoutExtension(asset.originalFileName);
    const fileName = `${fileNameBase}_${name}_${width}${getFilenameExtension(path)}`;
    return backendMedia.serveFromBackend(path, mimeTypes.lookup(path), CacheControl.PrivateWithCache, fileName);
  }

  private async render(
    asset: DerivedImageAsset,
    { name, width, height, preset }: ResolvedImagePreset,
    isEdited: boolean,
    { image: { colorspace, preview } }: SystemConfig,
  ): Promise<string> {
    const { backendMedia, derivedImageRepository, jobRepository, logger, mediaRepository, storageRepository } =
      this.deps;
    const source = selectDerivedImageSource(
      asset,
      { width, height },
      { previewSize: preview.size, edited: isEdited, isWebSupportedImage: mimeTypes.isWebSupportedImage },
    );
    if (!source) {
      // The thumbnails are not made yet, or could not be: what the endpoint answers without a preset, too.
      throw new NotFoundException('Asset media not found');
    }

    // Every render gets a file name of its own, so a deletion queued for an older file never hits a newer one.
    const variant = `${name}_${width}${isEdited ? '_edited' : ''}`;
    const filename = `${asset.id}_${variant}_${randomUUID()}.${preset.format}`;
    const outputPath = StorageCore.getNestedPath(StorageFolder.Thumbnails, asset.ownerId, filename);
    storageRepository.mkdirSync(dirname(outputPath));

    {
      await using local = await backendMedia.ensureLocalFile(source.path);
      using image = await mediaRepository.decodeImage(local.localPath, {
        profile: colorspace,
        strict: process.env.IMMICH_PROCESS_INVALID_IMAGES !== 'true',
        // The short side is shrunk to this while loading, so both sides still cover the output.
        size: Math.max(width, height),
      });
      await writeAtomically(outputPath, (path) =>
        image.saveCover(
          path,
          { format: preset.format, quality: preset.quality, progressive: false, effort: 'medium', decodingTier: 0 },
          { width, height, position: preset.position },
        ),
      );
    }

    const path = await backendMedia.persistFile(
      outputPath,
      getRelativeNestedPath(StorageFolder.Thumbnails, asset.ownerId, filename),
      mimeTypes.lookup(outputPath),
    );
    logger.debug(`Rendered derived image ${name}@${width} (${source.kind}) for asset ${asset.id}`);

    const recorded = await derivedImageRepository.create({
      assetId: asset.id,
      preset: name,
      width,
      height,
      isEdited,
      path,
    });
    if (recorded !== path) {
      await jobRepository.queue({ name: JobName.FileDelete, data: { files: [path] } });
    }
    return recorded;
  }
}
