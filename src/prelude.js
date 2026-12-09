'use strict';
// The fif prelude: standard library code written in fif itself.
module.exports = String.raw`
enum Option {
  Some(value)
  None
}

enum Result {
  Ok(value)
  Err(error)
}
`;
