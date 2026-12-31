import {
  Column,
  CreateDateColumn,
  ForeignKeyColumn,
  PrimaryGeneratedColumn,
  Table,
  Unique,
  type Generated,
  type Timestamp,
} from '@immich/sql-tools';
import { AssetTable } from 'src/schema/tables/asset.table.js';

// inReveal: the cache index of derived images (specs/2026-09-22-derived-image-presets-design.md), one row per rendered
// (asset, preset, width, edited) variant. Beside asset_file rather than in it: that table's key is
// (assetId, type, isEdited), and the thumbnail job owns its rows. These are written when a variant is first requested
// and dropped when the asset's thumbnails are made again or the preset leaves the config.
@Table('asset_derived_file')
@Unique({ columns: ['assetId', 'preset', 'width', 'isEdited'] })
export class AssetDerivedFileTable {
  @PrimaryGeneratedColumn()
  id!: Generated<string>;

  @ForeignKeyColumn(() => AssetTable, { onDelete: 'CASCADE', onUpdate: 'CASCADE' })
  assetId!: string;

  @CreateDateColumn()
  createdAt!: Generated<Timestamp>;

  @Column()
  preset!: string;

  @Column({ type: 'integer' })
  width!: number;

  @Column({ type: 'integer' })
  height!: number;

  @Column({ type: 'boolean', default: false })
  isEdited!: Generated<boolean>;

  @Column()
  path!: string;
}
