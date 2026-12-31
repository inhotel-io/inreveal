#![cfg(feature = "server")]

use native_core::colour::Profile;
use native_core::cover::{Cover, CoverPosition};
use native_core::image::{Bitmap, Decode};
use native_core::io::{Effort, Encode, Format, Source};
use native_core::vips;
use rs_vips::VipsImage as Image;
use rs_vips::enums::BandFormat;

const RED: [u8; 3] = [255, 0, 0];
const GREEN: [u8; 3] = [0, 255, 0];
const BLUE: [u8; 3] = [0, 0, 255];
const GREY: [u8; 3] = [128, 128, 128];

fn png(width: i32, height: i32, bands: i32, pixel: impl Fn(i32, i32) -> Vec<u8>) -> Vec<u8> {
    vips::init().unwrap();
    let pixels: Vec<u8> = (0..width * height)
        .flat_map(|i| pixel(i % width, i / width))
        .collect();
    Image::new_from_memory_copy(&pixels, width, height, bands, BandFormat::Uchar)
        .unwrap()
        .write_to_buffer(".png")
        .unwrap()
}

fn decode(png: &[u8], profile: Profile) -> Bitmap {
    let options = Decode {
        profile,
        strict: true,
        orientation: None,
        size: None,
    };
    Bitmap::decode(Source::Buffer(png), &options).unwrap()
}

fn encode(format: Format) -> Encode {
    Encode {
        format,
        quality: 100,
        progressive: false,
        effort: Effort::Low,
        decoding_tier: 0,
    }
}

/// `name` keeps the files of tests running at the same time apart.
fn cover(bitmap: &Bitmap, cover: Cover, format: Format, name: &str) -> Image {
    let path = std::env::temp_dir().join(format!("inreveal-cover-{name}"));
    let path = path.to_str().unwrap();
    bitmap.save_cover(&cover, encode(format), path).unwrap();
    // Read into memory, as the next test may write the same path.
    Image::new_from_file(path).unwrap().copy_memory().unwrap()
}

fn centre(width: u32, height: u32) -> Cover {
    Cover {
        width,
        height,
        position: CoverPosition::Center,
    }
}

fn pixel(image: &Image, x: i32, y: i32) -> Vec<f64> {
    image.getpoint(x, y).unwrap()
}

fn assert_near(actual: &[f64], expected: &[u8]) {
    for (actual, expected) in actual.iter().zip(expected) {
        assert!(
            (actual - f64::from(*expected)).abs() <= 24.0,
            "{actual} is not {expected}"
        );
    }
}

#[test]
fn makes_exactly_the_requested_size() {
    let outputs = [
        (1600, 900),
        (640, 360),
        (320, 180),
        (320, 320),
        (999, 562),
        (16, 2),
        (37, 1000),
    ];
    for (width, height) in [
        (1500, 1000),
        (1000, 1500),
        (1201, 677),
        (333, 999),
        (64, 48),
    ] {
        let bitmap = decode(&png(width, height, 3, |_, _| GREY.to_vec()), Profile::Srgb);
        for (cover_width, cover_height) in outputs {
            for position in [
                CoverPosition::Center,
                CoverPosition::Attention,
                CoverPosition::Entropy,
            ] {
                let options = Cover {
                    width: cover_width,
                    height: cover_height,
                    position,
                };
                let image = cover(&bitmap, options, Format::Jpeg, "size.jpeg");
                assert_eq!(
                    (image.get_width() as u32, image.get_height() as u32),
                    (cover_width, cover_height),
                    "{options:?} of {width}x{height}"
                );
                assert_near(&pixel(&image, 0, 0), &GREY);
            }
        }
    }
}

// Three bands side by side. A square crop of the middle is one of them, so a letterboxed or squeezed picture fails.
#[test]
fn crops_what_sticks_out_of_the_centre() {
    let bitmap = decode(
        &png(900, 300, 3, |x, _| {
            [RED, GREEN, BLUE][(x / 300) as usize].to_vec()
        }),
        Profile::Srgb,
    );
    let image = cover(&bitmap, centre(100, 100), Format::Jpeg, "bands.jpeg");
    for (x, y) in [(3, 3), (50, 50), (96, 96)] {
        assert_near(&pixel(&image, x, y), &GREEN);
    }
}

#[test]
fn finds_the_part_that_draws_the_eye() {
    // A saturated square on the right of a flat grey picture, outside the centre crop.
    let bitmap = decode(
        &png(900, 300, 3, |x, y| {
            let inside = (700..800).contains(&x) && (100..200).contains(&y);
            if inside { RED } else { GREY }.to_vec()
        }),
        Profile::Srgb,
    );
    let red = |position| {
        let options = Cover {
            width: 90,
            height: 90,
            position,
        };
        let image = cover(&bitmap, options, Format::Jpeg, "attention.jpeg");
        (0..90 * 90)
            .filter(|i| {
                let pixel = pixel(&image, i % 90, i / 90);
                pixel[0] > 200.0 && pixel[1] < 60.0
            })
            .count()
    };
    assert_eq!(red(CoverPosition::Center), 0);
    // The square is 30 x 30 pixels of the output.
    assert!(red(CoverPosition::Attention) > 600);
}

#[test]
fn finds_the_part_with_the_most_detail() {
    // Noise in the left third, flat elsewhere.
    let bitmap = decode(
        &png(900, 300, 3, |x, y| {
            if x >= 300 {
                return GREY.to_vec();
            }
            let value = ((x * 7919 + y * 104_729) % 251) as u8;
            vec![value, value.wrapping_mul(3), value.wrapping_mul(7)]
        }),
        Profile::Srgb,
    );
    let options = Cover {
        width: 150,
        height: 150,
        position: CoverPosition::Entropy,
    };
    let image = cover(&bitmap, options, Format::Jpeg, "entropy.jpeg");
    let flat = (0..150 * 150)
        .filter(|i| {
            pixel(&image, i % 150, i / 150)
                .iter()
                .all(|value| (value - 128.0).abs() < 3.0)
        })
        .count();
    assert!(flat < 150 * 150 / 4, "{flat} pixels are flat");
}

#[test]
fn enlarges_a_picture_smaller_than_the_output() {
    let bitmap = decode(
        &png(40, 30, 3, |x, _| if x < 20 { RED } else { BLUE }.to_vec()),
        Profile::Srgb,
    );
    let image = cover(&bitmap, centre(640, 360), Format::Jpeg, "enlarged.jpeg");
    assert_eq!((image.get_width(), image.get_height()), (640, 360));
    assert_near(&pixel(&image, 100, 180), &RED);
    assert_near(&pixel(&image, 540, 180), &BLUE);
}

// Averaging straight alpha would mix the green of transparent pixels into the red ones.
#[test]
fn keeps_the_colour_of_transparent_pixels_out_of_the_edges() {
    let bitmap = decode(
        &png(40, 40, 4, |x, _| {
            if x < 20 {
                vec![255, 0, 0, 255]
            } else {
                vec![0, 255, 0, 0]
            }
        }),
        Profile::Srgb,
    );
    let image = cover(&bitmap, centre(200, 200), Format::Webp, "alpha.webp");
    assert_eq!(image.get_bands(), 4);
    for x in 0..200 {
        let pixel = pixel(&image, x, 100);
        if pixel[3] > 64.0 {
            assert!(pixel[1] < 48.0, "green {} at {x}", pixel[1]);
        }
    }
    assert!(pixel(&image, 10, 100)[3] > 250.0);
    assert!(pixel(&image, 190, 100)[3] < 5.0);
}

#[test]
fn saves_with_the_profile_it_was_decoded_to() {
    let bitmap = decode(&png(60, 40, 3, |_, _| GREY.to_vec()), Profile::P3);
    let image = cover(&bitmap, centre(32, 32), Format::Webp, "profile.webp");
    assert_ne!(image.get_typeof("icc-profile-data").unwrap(), 0);
}
