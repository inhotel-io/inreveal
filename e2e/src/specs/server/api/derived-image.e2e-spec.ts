import { AssetMediaResponseDto, ImageFormat, LoginResponseDto, updateConfig } from '@immich/sdk';
import { exiftool } from 'exiftool-vendored';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import sharp from 'sharp';
import { Socket } from 'socket.io-client';
import { errorDto } from 'src/responses.js';
import { app, asBearerAuth, tempDir, testAssetDir, utils } from 'src/utils.js';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// inReveal: derived image presets (specs/2026-09-22-derived-image-presets-design.md)
const photo = `${testAssetDir}/metadata/gps-position/thompson-springs.jpg`;

describe('GET /assets/:id/thumbnail with a derived image preset', () => {
  let admin: LoginResponseDto;
  let websocket: Socket;
  let asset: AssetMediaResponseDto;

  const getVariant = (query: string) =>
    request(app).get(`/assets/${asset.id}/thumbnail?${query}`).set('Authorization', `Bearer ${admin.accessToken}`);

  beforeAll(async () => {
    await utils.resetDatabase();
    admin = await utils.adminSetup({ onboarding: false });
    websocket = await utils.connectWebsocket(admin.accessToken);

    asset = await utils.createAsset(admin.accessToken, {
      assetData: { filename: basename(photo), bytes: await readFile(photo) },
    });
    await utils.waitForWebsocketEvent({ event: 'assetUpload', id: asset.id });

    const config = await utils.getSystemConfig(admin.accessToken);
    const presets = {
      landscape: { aspectRatio: '16:9', widths: [640, 320] },
      square: { aspectRatio: '1:1', widths: [320], format: ImageFormat.Jpeg },
    };
    await updateConfig(
      { adminConfigDto: { ...config, image: { ...config.image, presets } } },
      { headers: asBearerAuth(admin.accessToken) },
    );
  });

  afterAll(async () => {
    await utils.resetAdminConfig(admin.accessToken);
    utils.disconnectWebsocket(websocket);
  });

  it('should render exactly the preset dimensions and format', async () => {
    const { status, body, type } = await getVariant('preset=landscape&width=640');

    expect(status).toBe(200);
    expect(type).toBe('image/webp');
    expect(await sharp(body).metadata()).toMatchObject({ width: 640, height: 360 });
  });

  it('should serve the same bytes from the cache on a repeat request', async () => {
    const first = await getVariant('preset=landscape&width=320');
    const second = await getVariant('preset=landscape&width=320');

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(Buffer.compare(first.body, second.body)).toBe(0);
  });

  it('should crop to a square when the preset says so', async () => {
    const { status, body, type } = await getVariant('preset=square&width=320');

    expect(status).toBe(200);
    expect(type).toBe('image/jpeg');
    expect(await sharp(body).metadata()).toMatchObject({ width: 320, height: 320 });
  });

  it('should not carry gps data into a derived image', async () => {
    const { status, body } = await getVariant('preset=square&width=320');
    expect(status).toBe(200);

    const file = join(tempDir, 'derived.jpg');
    await writeFile(file, body);
    const exifData = await exiftool.read(file);
    expect(exifData).not.toHaveProperty('GPSLongitude');
    expect(exifData).not.toHaveProperty('GPSLatitude');
  });

  it('should reject a width that is not configured for the preset', async () => {
    const { status, body } = await getVariant('preset=landscape&width=641');

    expect(status).toBe(400);
    expect(body).toEqual(errorDto.badRequest(expect.stringContaining('Width 641 is not configured')));
  });

  it('should reject an unknown preset', async () => {
    const { status, body } = await getVariant('preset=portrait&width=640');

    expect(status).toBe(400);
    expect(body).toEqual(errorDto.badRequest(expect.stringContaining('Unknown image preset')));
  });

  it('should require authentication like any other thumbnail', async () => {
    const { status, body } = await request(app).get(`/assets/${asset.id}/thumbnail?preset=landscape&width=640`);

    expect(status).toBe(401);
    expect(body).toEqual(errorDto.unauthorized);
  });
});
