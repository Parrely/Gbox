//! GBox for Windows: the core. Boxes, PINs, isolation, engines and files live here; the interface
//! (windows/ui) reaches them only through `core::Core::call`.

pub mod apps;
pub mod audit;
pub mod core;
pub mod engine;
pub mod frame;
pub mod importer;
pub mod model;
pub mod rows;
pub mod secrets;
pub mod store;
pub mod terminal;
pub mod win;
