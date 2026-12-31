//! inReveal: the addon's export for derived image presets.

use napi::bindgen_prelude::{AsyncTask, Result};
use napi_derive::napi;
use native_core::cover::Cover;
use native_core::io::Encode;

use crate::{Bitmap, Work};

#[napi]
impl Bitmap {
    /// Exactly `cover`'s size: scaled to cover it, with what sticks out cropped at `cover.position`.
    #[napi(ts_return_type = "Promise<void>")]
    pub fn save_cover(
        &self,
        output: String,
        encode: Encode,
        cover: Cover,
    ) -> Result<AsyncTask<Work<()>>> {
        let bitmap = self.open()?.clone();
        Ok(Work::new(move || {
            bitmap.save_cover(&cover, encode, &output)
        }))
    }
}
