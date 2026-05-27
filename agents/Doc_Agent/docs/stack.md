# stack.md — Project Hardware & Toolchain Specification

> [!IMPORTANT]
> This file is read by DocAgent during **Step 2 (Research)** to validate technical claims
> in raw documents. All fields must be populated. Use `[Needs completion]` if unknown —
> never leave a field blank or delete it. An incomplete `stack.md` causes DocAgent to
> degrade all drafts for this project to `confidence: low`.

**Scope:** This file covers one project. Place it at `agents/projects/[project-name]/stack.md`.
The global fallback lives at `agents/docs/stack.md` and covers shared/cross-project defaults.

---

## Identity

```yaml
project: [project-name]          # kebab-case, matches directory name
last_updated: YYYY-MM-DD
maintainer: [name or team]
```

---

## Hardware

```yaml
mcu:
  vendor: [ST | NXP | Nordic | TI | Microchip | ...]
  family: [STM32H7 | STM32F4 | nRF52 | ...]
  part_number: [e.g. STM32H743ZIT6]
  revision: [e.g. Rev Y — from chip marking or CubeMX]

board:
  name: [e.g. Nucleo-H743ZI2 | custom]
  schematic_ref: [path or [Needs completion]]

clock:
  hse_mhz: [e.g. 25]
  sysclk_mhz: [e.g. 480]
  hclk_mhz: [e.g. 240]
  apb1_mhz: [e.g. 120]
  apb2_mhz: [e.g. 240]

memory:
  flash_kb: [e.g. 2048]
  sram_kb: [e.g. 1024]          # total; list regions if relevant
  dtcmram_kb: [e.g. 128]
  itcmram_kb: [e.g. 64]

cache:
  icache: enabled | disabled
  dcache: enabled | disabled
  mpu_regions: [number or [Needs completion]]
```

---

## Toolchain

```yaml
toolchain:
  compiler: [e.g. arm-none-eabi-gcc]
  version: [e.g. 12.3.1]
  ide: [e.g. STM32CubeIDE 1.14.0 | CLion | VS Code + CMake]
  build_system: [e.g. Makefile | CMake | STM32CubeIDE managed]
  optimization: [e.g. -O2 | -Os | -O0]
  c_standard: [e.g. C11]
  cpp_standard: [e.g. C++17 | none]
```

---

## Firmware Stack

```yaml
hal:
  library: [e.g. STM32H7 HAL | LL | CMSIS-Driver]
  version: [e.g. 1.11.2]
  cube_fw_version: [e.g. STM32Cube_FW_H7_V1.11.2]

rtos:
  name: [FreeRTOS | Zephyr | ThreadX | bare-metal]
  version: [e.g. FreeRTOS 10.5.1]
  port: [e.g. ARM_CM7 | ARM_CM4F]
  config_file: [path to FreeRTOSConfig.h or [Needs completion]]
  tick_rate_hz: [e.g. 1000]
  heap_model: [heap_4 | heap_5 | heap_3 | N/A]
  total_heap_kb: [e.g. 256]

middleware:
  - name: [e.g. FatFS]
    version: [e.g. R0.15]
  - name: [e.g. LwIP]
    version: [e.g. 2.1.3]
  # add or remove entries as needed
```

---

## Key Peripheral Configuration

Document only peripherals that are actively used and whose configuration is non-obvious.

```yaml
peripherals:
  - name: UART1
    mode: [e.g. DMA TX/RX | interrupt | polling]
    baud: [e.g. 115200]
    notes: [e.g. used for debug output; TX DMA stream 7]

  - name: SPI2
    mode: [e.g. DMA full-duplex]
    clock_mhz: [e.g. 40]
    notes: [Needs completion]

  # add entries per active peripheral
```

---

## Known Constraints & Errata

List any silicon errata workarounds, hardware quirks, or hard project constraints
that DocAgent should be aware of when validating notes.

```yaml
errata:
  - id: [e.g. STM32H7 ES0392 Rev 8 — 2.2.6]
    description: [brief description]
    workaround_applied: yes | no | partial

constraints:
  - [e.g. Flash latency must be ≥ 4 WS at 480 MHz with VOS0]
  - [e.g. DMA buffers must be in AXI SRAM — not DTCMRAM]
```

---

## Validation Checklist (for DocAgent)

When DocAgent reads this file, it checks the following. Missing fields degrade confidence.

- [ ] `mcu.part_number` is populated
- [ ] `clock.sysclk_mhz` is populated
- [ ] `hal.version` is populated
- [ ] `rtos.name` is populated (even if `bare-metal`)
- [ ] At least one `errata` entry exists or explicitly states `errata: []`
