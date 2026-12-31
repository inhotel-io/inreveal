import { BadRequestException, NotFoundException } from '@nestjs/common';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { Mock } from 'vitest';
import { DiskStorageBackend } from 'src/backends/disk-storage.backend.js';
import { StorageCore } from 'src/cores/storage.core.js';
import { AssetMediaCreateDto } from 'src/dtos/asset-media.dto.js';
import { MapAsset } from 'src/dtos/asset-response.dto.js';
import { AssetFileType, CacheControl, ImageFormat, JobName } from 'src/enum.js';
import { ImagePresetPosition } from 'src/gallery/dtos/image-preset.dto.js';
import { storageBackends } from 'src/gallery/utils/storage-backends.js';
import { StorageRepository } from 'src/repositories/storage.repository.js';
import { AssetMediaService } from 'src/services/asset-media.service.js';
import { clearConfigCache } from 'src/utils/config.js';
import { ImmichFileResponse } from 'src/utils/file.js';
import { AssetFactory } from 'test/factories/asset.factory.js';
import { AuthFactory } from 'test/factories/auth.factory.js';
import { authStub } from 'test/fixtures/auth.stub.js';
import { ServiceMocks, newTestService } from 'test/utils.js';

const createDto = Object.freeze({
  fileCreatedAt: new Date('2022-06-19T23:41:36.910Z'),
  fileModifiedAt: new Date('2022-06-19T23:41:36.910Z'),
  isFavorite: false,
}) as AssetMediaCreateDto;

// owned by authStub.user1, which is who uploads it
const assetEntity = Object.freeze({ id: 'id_1', ownerId: authStub.user1.user.id }) as MapAsset & {
  isFavorite: boolean;
};

const newFile = () => ({
  uuid: 'random-uuid',
  originalPath: '/dev/null',
  mimeType: 'image/heic',
  checksum: Buffer.from('file hash', 'utf8'),
  originalName: 'asset_1.HEIC',
  size: 42,
});

const newSidecarFile = () => ({
  uuid: 'random-sidecar-uuid',
  originalPath: '/dev/null',
  mimeType: 'application/xml',
  checksum: Buffer.from('sidecar hash', 'utf8'),
  originalName: 'asset_1.xmp',
  size: 12,
});

const expectedKey = 'upload/user-id/id/_1/id_1';
const expectedSidecarKey = 'upload/user-id/id/_1/id_1.xmp';

describe('AssetMediaService.uploadAsset on an S3 write backend', () => {
  let sut: AssetMediaService;
  let mocks: ServiceMocks;
  let s3Backend: { put: ReturnType<typeof vi.fn>; delete: ReturnType<typeof vi.fn> };
  let previousS3Backend: unknown;
  let previousWriteBackendType: unknown;

  beforeAll(() => {
    (storageBackends as any).diskBackend = new DiskStorageBackend('/data', {} as StorageRepository);
  });

  beforeEach(() => {
    ({ sut, mocks } = newTestService(AssetMediaService));
    s3Backend = { put: vi.fn().mockResolvedValue(void 0), delete: vi.fn().mockResolvedValue(void 0) };
    previousS3Backend = (storageBackends as any).s3Backend;
    previousWriteBackendType = (storageBackends as any).writeBackendType;
    (storageBackends as any).s3Backend = s3Backend;
    (storageBackends as any).writeBackendType = 's3';
    mocks.asset.create.mockResolvedValue(assetEntity);
    // the move's transaction saves both rows; a test of a save that finds the rows changed overrides this
    mocks.galleryAsset.saveUploadMove.mockResolvedValue(true);
  });

  afterEach(() => {
    (storageBackends as any).s3Backend = previousS3Backend;
    (storageBackends as any).writeBackendType = previousWriteBackendType;
  });

  it('uploads the original, points the asset at its key and deletes the local file', async () => {
    const file = newFile();

    await sut.uploadAsset(authStub.user1, createDto, file);

    expect(s3Backend.put).toHaveBeenCalledWith(expectedKey, expect.anything(), {
      contentType: 'application/octet-stream',
    });
    expect(mocks.galleryAsset.saveUploadMove).toHaveBeenCalledWith(
      { id: assetEntity.id, from: '/dev/null', to: expectedKey },
      undefined,
    );
    expect(mocks.storage.unlink).toHaveBeenCalledWith('/dev/null');
    expect(mocks.job.queue).not.toHaveBeenCalledWith(expect.objectContaining({ name: JobName.FileDelete }));
    expect(s3Backend.delete).not.toHaveBeenCalled();
  });

  it('queues the uploaded S3 original for deletion when post-upload processing fails', async () => {
    const file = newFile();
    const error = new Error('failed after s3 upload');
    mocks.event.emit.mockRejectedValue(error);

    await expect(sut.uploadAsset(authStub.user1, createDto, file)).rejects.toThrow(error);

    expect(s3Backend.put).toHaveBeenCalledWith(expectedKey, expect.anything(), {
      contentType: 'application/octet-stream',
    });
    expect(mocks.galleryAsset.saveUploadMove).toHaveBeenCalledWith(
      { id: assetEntity.id, from: '/dev/null', to: expectedKey },
      undefined,
    );
    expect(mocks.asset.remove).toHaveBeenCalledWith({ id: assetEntity.id });
    // FileDelete routes a relative key to the S3 backend (StorageService.handleDeleteFiles)
    expect(mocks.job.queue).toHaveBeenCalledWith({
      name: JobName.FileDelete,
      data: { files: [expectedKey, undefined] },
    });
    expect(mocks.user.updateUsage).not.toHaveBeenCalled();
  });

  it('keeps the uploaded S3 objects when removing the incomplete asset row fails', async () => {
    const error = new Error('failed after s3 upload');
    mocks.event.emit.mockRejectedValue(error);
    mocks.asset.remove.mockRejectedValue(new Error('remove failed'));

    await expect(sut.uploadAsset(authStub.user1, createDto, newFile(), newSidecarFile())).rejects.toThrow();

    expect(mocks.asset.remove).toHaveBeenCalledWith({ id: assetEntity.id });
    expect(mocks.job.queue).not.toHaveBeenCalledWith({
      name: JobName.FileDelete,
      data: { files: [expectedKey, expectedSidecarKey] },
    });
    expect(s3Backend.delete).not.toHaveBeenCalled();
  });

  it('keeps the uploaded S3 objects and removes the asset when the save has an unknown outcome', async () => {
    const error = new Error('connection lost during COMMIT');
    mocks.galleryAsset.saveUploadMove.mockRejectedValue(error);

    await expect(sut.uploadAsset(authStub.user1, createDto, newFile(), newSidecarFile())).rejects.toThrow(error);

    expect(s3Backend.delete).not.toHaveBeenCalled();
    expect(mocks.storage.unlink).not.toHaveBeenCalled();
    expect(mocks.asset.remove).toHaveBeenCalledWith({ id: assetEntity.id });
    // the caller's cleanup of the local files, which the move left in place
    expect(mocks.job.queue).toHaveBeenCalledWith({
      name: JobName.FileDelete,
      data: { files: ['/dev/null', '/dev/null'] },
    });
    expect(mocks.user.updateUsage).not.toHaveBeenCalled();
  });

  it('preserves the original upload error when deleting an unsaved S3 object fails', async () => {
    const error = new Error('s3 put failed');
    s3Backend.put.mockRejectedValue(error);
    s3Backend.delete.mockRejectedValue(new Error('s3 delete failed'));

    await expect(sut.uploadAsset(authStub.user1, createDto, newFile())).rejects.toThrow(error);

    expect(mocks.galleryAsset.saveUploadMove).not.toHaveBeenCalled();
    expect(mocks.asset.remove).toHaveBeenCalledWith({ id: assetEntity.id });
    expect(s3Backend.delete).toHaveBeenCalledWith(expectedKey);
    expect(mocks.user.updateUsage).not.toHaveBeenCalled();
  });

  it('deletes the uploaded S3 objects that no row names when the sidecar upload fails', async () => {
    const error = new Error('s3 sidecar put failed');
    s3Backend.put.mockResolvedValueOnce(void 0).mockRejectedValueOnce(error);
    // the asset's rows still name the local files, as the caller saved them
    mocks.asset.getById.mockResolvedValue({
      ...assetEntity,
      originalPath: '/dev/null',
      files: [{ type: AssetFileType.Sidecar, isEdited: false, path: '/dev/null' }],
    } as any);

    await expect(sut.uploadAsset(authStub.user1, createDto, newFile(), newSidecarFile())).rejects.toThrow(error);

    expect(s3Backend.put).toHaveBeenCalledWith(expectedKey, expect.anything(), {
      contentType: 'application/octet-stream',
    });
    expect(s3Backend.put).toHaveBeenCalledWith(expectedSidecarKey, expect.anything());
    expect(mocks.galleryAsset.saveUploadMove).not.toHaveBeenCalled();
    expect(mocks.asset.remove).toHaveBeenCalledWith({ id: assetEntity.id });
    expect(s3Backend.delete).toHaveBeenCalledWith(expectedKey);
    expect(s3Backend.delete).toHaveBeenCalledWith(expectedSidecarKey);
    expect(mocks.user.updateUsage).not.toHaveBeenCalled();
  });

  it('keeps an uploaded S3 object that a row names when another writer saved first', async () => {
    mocks.galleryAsset.saveUploadMove.mockResolvedValue(false);
    mocks.asset.getById.mockResolvedValue({ ...assetEntity, originalPath: expectedKey, files: [] } as any);

    await expect(sut.uploadAsset(authStub.user1, createDto, newFile(), newSidecarFile())).rejects.toThrow(
      'was changed by another writer',
    );

    expect(s3Backend.delete).not.toHaveBeenCalledWith(expectedKey);
    expect(s3Backend.delete).toHaveBeenCalledWith(expectedSidecarKey);
    expect(mocks.storage.unlink).not.toHaveBeenCalled();
  });

  it('points the sidecar row at its key after a successful upload', async () => {
    await sut.uploadAsset(authStub.user1, createDto, newFile(), newSidecarFile());

    expect(mocks.galleryAsset.saveUploadMove).toHaveBeenCalledWith(
      { id: assetEntity.id, from: '/dev/null', to: expectedKey },
      { from: '/dev/null', to: expectedSidecarKey },
    );
    expect(mocks.storage.unlink).toHaveBeenCalledTimes(2);
    expect(mocks.job.queue).not.toHaveBeenCalledWith(expect.objectContaining({ name: JobName.FileDelete }));
  });
});

describe('AssetMediaService.uploadAsset on disk', () => {
  let sut: AssetMediaService;
  let mocks: ServiceMocks;

  beforeEach(() => {
    ({ sut, mocks } = newTestService(AssetMediaService));
    mocks.asset.create.mockResolvedValue(assetEntity);
  });

  // #569: a row that outlives its files turns a client retry into a duplicate of a row with no file
  it('keeps the uploaded files when removing the incomplete asset row fails', async () => {
    const file = { ...newFile(), originalPath: 'fake_path/asset_1.heic' };
    mocks.asset.upsertExif.mockRejectedValue(new Error('failed after asset create'));
    mocks.asset.remove.mockRejectedValue(new Error('remove failed'));

    await expect(sut.uploadAsset(authStub.user1, createDto, file)).rejects.toThrow();

    expect(mocks.asset.remove).toHaveBeenCalledWith({ id: assetEntity.id });
    expect(mocks.job.queue).not.toHaveBeenCalledWith({
      name: JobName.FileDelete,
      data: { files: [file.originalPath, undefined] },
    });
    expect(mocks.user.updateUsage).not.toHaveBeenCalled();
  });
});

// the row shape DerivedImageRepository.getAsset returns
const forDerivedImage = (asset: ReturnType<ReturnType<typeof AssetFactory.from>['build']>, files = asset.files) => ({
  id: asset.id,
  ownerId: asset.ownerId,
  type: asset.type,
  originalPath: asset.originalPath,
  originalFileName: asset.originalFileName,
  exifImageWidth: 6000,
  exifImageHeight: 4000,
  orientation: null,
  files,
});

// inReveal: derived image presets, `?preset=&width=` (specs/2026-09-22-derived-image-presets-design.md)
describe('AssetMediaService.viewThumbnail with a derived image preset', () => {
  const presets = {
    landscape: { aspectRatio: '16:9', widths: [1600, 320] },
    square: { aspectRatio: '1:1', widths: [1024], position: ImagePresetPosition.Attention, format: ImageFormat.Jpeg },
  };
  const previewPath = '/data/thumbs/admin/aa/bb/asset_preview.jpeg';

  let sut: AssetMediaService;
  let mocks: ServiceMocks;
  let mediaLocation: string;
  let previousMediaLocation: string;
  let previousDiskBackend: unknown;
  let saveCover: Mock<(path: string) => Promise<void>>;

  const newAsset = () => AssetFactory.from().file({ type: AssetFileType.Preview, path: previewPath }).build();

  beforeEach(async () => {
    ({ sut, mocks } = newTestService(AssetMediaService));
    clearConfigCache();
    mocks.systemMetadata.get.mockResolvedValue({ image: { presets } } as any);

    mediaLocation = await mkdtemp(join(tmpdir(), 'derived-image-'));
    previousMediaLocation = StorageCore.getMediaLocation();
    StorageCore.setMediaLocation(mediaLocation);
    previousDiskBackend = (storageBackends as any).diskBackend;
    (storageBackends as any).diskBackend = new DiskStorageBackend(mediaLocation, {} as StorageRepository);

    saveCover = vi.fn(async (path: string) => {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, 'image');
    });
    mocks.media.decodeImage.mockResolvedValue({ saveCover, [Symbol.dispose]: vi.fn() } as any);
    mocks.derivedImage.create.mockImplementation(({ path }) => Promise.resolve(path));
  });

  afterEach(async () => {
    StorageCore.setMediaLocation(previousMediaLocation);
    (storageBackends as any).diskBackend = previousDiskBackend;
    await rm(mediaLocation, { recursive: true, force: true });
  });

  it('rejects an unknown preset before it touches the asset', async () => {
    mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['id']));

    await expect(sut.viewThumbnail(authStub.admin, 'id', { preset: 'portrait', width: 1600 })).rejects.toThrow(
      BadRequestException,
    );
    expect(mocks.derivedImage.getAsset).not.toHaveBeenCalled();
    expect(mocks.media.decodeImage).not.toHaveBeenCalled();
  });

  it('checks access before anything else', async () => {
    await expect(sut.viewThumbnail(authStub.admin, 'id', { preset: 'landscape', width: 1600 })).rejects.toThrow(
      'Not found or no asset.view access',
    );
    expect(mocks.derivedImage.getAsset).not.toHaveBeenCalled();
  });

  it('rejects a width that is not configured for the preset', async () => {
    mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['id']));

    await expect(sut.viewThumbnail(authStub.admin, 'id', { preset: 'landscape', width: 1601 })).rejects.toThrow(
      'Width 1601 is not configured for preset "landscape"',
    );
    expect(mocks.media.decodeImage).not.toHaveBeenCalled();
  });

  it('rejects every preset request when none are configured, which is the default', async () => {
    mocks.systemMetadata.get.mockResolvedValue({});
    mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['id']));

    await expect(sut.viewThumbnail(authStub.admin, 'id', { preset: 'landscape', width: 1600 })).rejects.toThrow(
      BadRequestException,
    );
  });

  it('serves a cached variant without rendering it again', async () => {
    const asset = newAsset();
    const path = `/data/thumbs/admin/aa/bb/${asset.id}_landscape_1600.webp`;
    mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));
    mocks.derivedImage.getAsset.mockResolvedValue(forDerivedImage(asset));
    mocks.derivedImage.get.mockResolvedValue({ path });

    await expect(sut.viewThumbnail(authStub.admin, asset.id, { preset: 'landscape', width: 1600 })).resolves.toEqual(
      new ImmichFileResponse({
        path,
        cacheControl: CacheControl.PrivateWithCache,
        contentType: 'image/webp',
        fileName: `IMG_${asset.id}_landscape_1600.webp`,
      }),
    );
    expect(mocks.derivedImage.get).toHaveBeenCalledWith({
      assetId: asset.id,
      preset: 'landscape',
      width: 1600,
      isEdited: false,
    });
    expect(mocks.media.decodeImage).not.toHaveBeenCalled();
    expect(mocks.derivedImage.create).not.toHaveBeenCalled();
  });

  it('renders, moves into place, records and serves a variant nobody asked for before', async () => {
    const asset = newAsset();
    mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));
    mocks.derivedImage.getAsset.mockResolvedValue(forDerivedImage(asset));

    const response = await sut.viewThumbnail(authStub.admin, asset.id, { preset: 'landscape', width: 1600 });

    expect(mocks.media.decodeImage).toHaveBeenCalledExactlyOnceWith(previewPath, {
      profile: 'p3',
      strict: true,
      size: 1600,
    });
    expect(saveCover).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/\.webp$/),
      { format: 'webp', quality: 80, progressive: false, effort: 'medium', decodingTier: 0 },
      { width: 1600, height: 900, position: 'center' },
    );

    const { path, ...row } = mocks.derivedImage.create.mock.calls[0][0];
    expect(row).toEqual({ assetId: asset.id, preset: 'landscape', width: 1600, height: 900, isEdited: false });
    // the storage usage report takes the asset from the start of the file name
    expect(path).toMatch(
      new RegExp(
        String.raw`^${mediaLocation}/thumbs/${asset.ownerId}/../../${asset.id}_landscape_1600_[\da-f-]{36}\.webp$`,
      ),
    );
    expect(existsSync(path)).toBe(true);
    // written under another name first, so a half-written file is never at a path a row names
    expect(saveCover.mock.calls[0][0]).not.toBe(path);
    expect(response).toEqual(
      new ImmichFileResponse({
        path,
        cacheControl: CacheControl.PrivateWithCache,
        contentType: 'image/webp',
        fileName: `IMG_${asset.id}_landscape_1600.webp`,
      }),
    );
  });

  it('uses the position and format of the preset, and the edited picture when asked for it', async () => {
    const editedPath = previewPath.replace('.jpeg', '_edited.jpeg');
    const asset = AssetFactory.from()
      .file({ type: AssetFileType.Preview, path: previewPath })
      .file({ type: AssetFileType.Preview, path: editedPath, isEdited: true })
      .build();
    mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));
    mocks.derivedImage.getAsset.mockResolvedValue(forDerivedImage(asset));

    await sut.viewThumbnail(authStub.admin, asset.id, { preset: 'square', width: 1024, edited: true });

    expect(mocks.media.decodeImage).toHaveBeenCalledWith(editedPath, expect.anything());
    expect(saveCover).toHaveBeenCalledWith(
      expect.stringMatching(/\.jpeg$/),
      expect.objectContaining({ format: 'jpeg' }),
      { width: 1024, height: 1024, position: 'attention' },
    );
    expect(mocks.derivedImage.create).toHaveBeenCalledWith(
      expect.objectContaining({
        isEdited: true,
        path: expect.stringMatching(/_square_1024_edited_[\da-f-]{36}\.jpeg$/),
      }),
    );
  });

  it('cuts from the original when the preview would have to be enlarged', async () => {
    // A portrait original (orientation 6): its preview is only 1440 wide, so 1600 needs the original.
    const asset = newAsset();
    mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));
    mocks.derivedImage.getAsset.mockResolvedValue({ ...forDerivedImage(asset), orientation: '6' });

    await sut.viewThumbnail(authStub.admin, asset.id, { preset: 'landscape', width: 1600 });

    expect(mocks.media.decodeImage).toHaveBeenCalledWith(asset.originalPath, expect.anything());
  });

  it('renders a variant once for requests that arrive together', async () => {
    const asset = newAsset();
    mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));
    mocks.derivedImage.getAsset.mockResolvedValue(forDerivedImage(asset));
    let recorded: { path: string } | undefined;
    mocks.derivedImage.get.mockImplementation(() => Promise.resolve(recorded));
    mocks.derivedImage.create.mockImplementation(({ path }) => {
      recorded = { path };
      return Promise.resolve(path);
    });

    const request = () => sut.viewThumbnail(authStub.admin, asset.id, { preset: 'landscape', width: 320 });
    const responses = await Promise.all([request(), request(), request()]);

    expect(saveCover).toHaveBeenCalledOnce();
    expect(new Set(responses.map((response) => (response as ImmichFileResponse).path))).toEqual(
      new Set([recorded!.path]),
    );
  });

  it('serves the variant another server process recorded first and drops its own', async () => {
    const asset = newAsset();
    const first = `/data/thumbs/admin/aa/bb/${asset.id}_landscape_320_first.webp`;
    mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));
    mocks.derivedImage.getAsset.mockResolvedValue(forDerivedImage(asset));
    mocks.derivedImage.create.mockResolvedValue(first);

    const response = await sut.viewThumbnail(authStub.admin, asset.id, { preset: 'landscape', width: 320 });

    expect(response).toEqual(expect.objectContaining({ path: first }));
    expect(mocks.job.queue).toHaveBeenCalledExactlyOnceWith({
      name: JobName.FileDelete,
      data: { files: [mocks.derivedImage.create.mock.calls[0][0].path] },
    });
  });

  it('leaves no file and no row when the picture cannot be rendered', async () => {
    const asset = newAsset();
    mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));
    mocks.derivedImage.getAsset.mockResolvedValue(forDerivedImage(asset));
    saveCover.mockImplementation(async (path: string) => {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, 'half an image');
      throw new Error('vips: corrupt');
    });

    await expect(sut.viewThumbnail(authStub.admin, asset.id, { preset: 'landscape', width: 320 })).rejects.toThrow(
      'vips: corrupt',
    );

    const entries = await readdir(mediaLocation, { recursive: true, withFileTypes: true });
    expect(entries.filter((entry) => entry.isFile())).toEqual([]);
    expect(mocks.derivedImage.create).not.toHaveBeenCalled();
  });

  it('answers 404 when the asset has no generated files yet and its original cannot be shown', async () => {
    const asset = AssetFactory.from({
      originalFileName: 'IMG_1.CR2',
      originalPath: '/data/library/IMG_1.CR2',
    }).build();
    mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));
    mocks.derivedImage.getAsset.mockResolvedValue(forDerivedImage(asset, []));

    await expect(sut.viewThumbnail(authStub.admin, asset.id, { preset: 'landscape', width: 320 })).rejects.toThrow(
      NotFoundException,
    );
    expect(mocks.media.decodeImage).not.toHaveBeenCalled();
  });

  it('hides the original file name behind a shared link that does not show metadata', async () => {
    const asset = newAsset();
    const auth = AuthFactory.from().sharedLink({ showExif: false }).build();
    mocks.access.asset.checkSharedLinkAccess.mockResolvedValue(new Set([asset.id]));
    mocks.derivedImage.getAsset.mockResolvedValue(forDerivedImage(asset));
    mocks.derivedImage.get.mockResolvedValue({ path: `/data/thumbs/${asset.id}_landscape_320.webp` });

    const response = await sut.viewThumbnail(auth, asset.id, { preset: 'landscape', width: 320 });

    expect(response).toEqual(expect.objectContaining({ fileName: `${asset.id}_landscape_320.webp` }));
    // shared links always see the edited picture, as they do without a preset
    expect(mocks.derivedImage.get).toHaveBeenCalledWith(expect.objectContaining({ isEdited: true }));
  });

  it('uploads the variant to an S3 write backend and records its key', async () => {
    const s3Backend = {
      put: vi.fn().mockResolvedValue(void 0),
      getServeStrategy: vi.fn().mockResolvedValue({ type: 'redirect', url: 'https://bucket.example/signed' }),
    };
    const previousS3Backend = (storageBackends as any).s3Backend;
    const previousWriteBackendType = (storageBackends as any).writeBackendType;
    (storageBackends as any).s3Backend = s3Backend;
    (storageBackends as any).writeBackendType = 's3';
    try {
      const asset = newAsset();
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));
      mocks.derivedImage.getAsset.mockResolvedValue(forDerivedImage(asset));
      const stream = Readable.from('image');
      mocks.storage.createPlainReadStream.mockReturnValue(stream);

      await sut.viewThumbnail(authStub.admin, asset.id, { preset: 'landscape', width: 320 });

      const key = expect.stringMatching(
        new RegExp(String.raw`^thumbs/${asset.ownerId}/../../${asset.id}_landscape_320_[\da-f-]{36}\.webp$`),
      );
      expect(s3Backend.put).toHaveBeenCalledExactlyOnceWith(key, stream, { contentType: 'image/webp' });
      expect(mocks.storage.unlink).toHaveBeenCalledExactlyOnceWith(join(mediaLocation, s3Backend.put.mock.calls[0][0]));
      expect(mocks.derivedImage.create).toHaveBeenCalledWith(expect.objectContaining({ path: key }));
      expect(s3Backend.getServeStrategy).toHaveBeenCalledWith(key, expect.anything());
    } finally {
      (storageBackends as any).s3Backend = previousS3Backend;
      (storageBackends as any).writeBackendType = previousWriteBackendType;
    }
  });
});
