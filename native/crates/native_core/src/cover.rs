//! inReveal: the exact-size crop behind derived image presets (specs/2026-09-22-derived-image-presets-design.md).

use napi_derive::napi;
use rs_vips::VipsImage as Image;
use rs_vips::enums::{BandFormat, Interesting, Kernel, OperationRound};
use rs_vips::voption::{Setter, VOption};

use crate::image::{Bitmap, Fit, Transform};
use crate::io::Encode;
use crate::vips::Result;

/// Where the crop comes from when the picture has another aspect ratio than the output.
#[napi(string_enum = "lowercase")]
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum CoverPosition {
    Center,
    /// The part that draws the eye: skin tones, saturated colours and edges.
    Attention,
    /// The part with the most detail.
    Entropy,
}

/// The exact size of an output. The picture is scaled to cover it and what sticks out is cropped.
#[napi(object)]
#[derive(Clone, Copy, Debug)]
pub struct Cover {
    pub width: u32,
    pub height: u32,
    pub position: CoverPosition,
}

impl CoverPosition {
    fn interesting(self) -> Interesting {
        match self {
            Self::Center => Interesting::Centre,
            Self::Attention => Interesting::Attention,
            Self::Entropy => Interesting::Entropy,
        }
    }
}

impl Cover {
    /// The size of a picture's short side at which both of its sides reach the output's.
    fn short_side(&self, width: u32, height: u32) -> u32 {
        let (width, height) = (u64::from(width), u64::from(height));
        let short = width.min(height);
        let for_width = (u64::from(self.width) * short).div_ceil(width);
        let for_height = (u64::from(self.height) * short).div_ceil(height);
        for_width.max(for_height) as u32
    }

    /// `Transform` never enlarges, so a picture smaller than the output is enlarged here.
    fn enlarge(&self, image: Image) -> Result<Image> {
        let scale = (f64::from(self.width) / f64::from(image.get_width()))
            .max(f64::from(self.height) / f64::from(image.get_height()));
        if scale <= 1.0 {
            return Ok(image);
        }
        let resize = |image: &Image| {
            image.resize_with_opts(scale, VOption::new().set("kernel", Kernel::Lanczos3 as i32))
        };
        if image.hasalpha() {
            // Straight alpha would bleed the colour of transparent pixels into the edges.
            return Ok(resize(&image.premultiply()?)?
                .unpremultiply()?
                .round(OperationRound::Rint)?
                .cast(BandFormat::Uchar)?);
        }
        Ok(resize(&image)?)
    }

    fn crop(&self, image: Image) -> Result<Image> {
        // Finding the crop reads the whole picture once more.
        let image = match self.position {
            CoverPosition::Center => image,
            _ => image.copy_memory()?,
        };
        Ok(image.smartcrop_with_opts(
            self.width as i32,
            self.height as i32,
            VOption::new().set("interesting", self.position.interesting() as i32),
        )?)
    }
}

impl Bitmap {
    /// The output is SDR, as an adjusted image is.
    pub fn save_cover(&self, cover: &Cover, encode: Encode, path: &str) -> Result<()> {
        let transform = Transform {
            crop: None,
            steps: vec![],
            size: Some(cover.short_side(self.width(), self.height())),
            fit: Fit::Outside,
        };
        let image = cover.enlarge(self.output(&transform, None)?)?;
        encode.save(&cover.crop(image)?, path)
    }
}
