//! Navigation core: route requests and comparison, turn-by-turn guidance,
//! official traffic matching and local place search. It performs no I/O and
//! reads no clock: hosts supply bytes, positions and times, and own every
//! network request, permission and stored file.
//!
//! The same C ABI (see `ffi`) serves WebAssembly, Android (JNI) and Apple
//! (C import) hosts.

mod ffi;
mod fold;
pub mod geo;
pub mod guide;
pub mod lanes;
pub mod map;
mod name_fold;
pub mod pairing;
pub mod places;
pub mod route;
pub mod search;
pub mod stops;
pub mod walks;

pub use ffi::NavBuffer;
/// The strict JSON reader and the traffic model come from Traffic Kit.
pub use forgesworn_traffic as traffic;
pub use forgesworn_traffic::json;
