#include "lld/Common/Driver.h"
LLD_HAS_DRIVER(wasm)
int main(int argc, char **argv) {
  return lld::lldMain({argv, static_cast<size_t>(argc)}, llvm::outs(), llvm::errs(),
                      {{lld::Wasm, &lld::wasm::link}}).retCode;
}
