import { Injectable } from '@nestjs/common';
import { OnEvent, OnJob } from 'src/decorators.js';
import { JobName, JobStatus, QueueName } from 'src/enum.js';
import { listConfiguredPresetVariants } from 'src/gallery/utils/image-preset.js';
import type { ArgOf } from 'src/repositories/event.repository.js';
import { BaseService } from 'src/services/base.service.js';

/** inReveal: keeps the derived image cache in step with the photos and the config (specs/2026-09-22-derived-image-presets-design.md). */
@Injectable()
export class DerivedImageService extends BaseService {
  // Variants were cut from the files these jobs have just replaced. Chained off JobSuccess, which is emitted before
  // clients hear of the new thumbnails, so the thumbnail jobs themselves stay upstream's.
  @OnEvent({ name: 'JobSuccess' })
  async onJobSuccess({ job, response }: ArgOf<'JobSuccess'>) {
    if (response !== JobStatus.Success) {
      return;
    }

    if (
      job.name === JobName.AssetGenerateThumbnails ||
      job.name === JobName.AssetEditThumbnailGeneration ||
      job.name === JobName.AssetVideoTrimGenerate
    ) {
      await this.invalidate(job.data.id);
    }
  }

  // The nightly cleanup. Nothing can request a variant whose preset or width has left the config.
  @OnJob({ name: JobName.AssetDerivedFileCleanup, queue: QueueName.BackgroundTask })
  async handleDerivedFileCleanup(): Promise<JobStatus> {
    const { image } = await this.getConfig({ withCache: false });
    const valid = listConfiguredPresetVariants(image.presets);

    let removed = 0;
    for (;;) {
      const files = await this.derivedImageRepository.deleteStale(valid);
      if (files.length === 0) {
        break;
      }
      removed += files.length;
      await this.jobRepository.queue({ name: JobName.FileDelete, data: { files } });
    }

    if (removed > 0) {
      this.logger.log(`Removed ${removed} derived image(s) no longer covered by image.presets`);
    }
    return JobStatus.Success;
  }

  private async invalidate(assetId: string) {
    const files = await this.derivedImageRepository.deleteForAsset(assetId);
    if (files.length > 0) {
      await this.jobRepository.queue({ name: JobName.FileDelete, data: { files } });
    }
  }
}
