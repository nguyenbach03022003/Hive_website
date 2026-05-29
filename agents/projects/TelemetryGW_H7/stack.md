# stack.md - Project Hardware & Toolchain Specification

> [!IMPORTANT]
> This file is read by DocAgent during Step 2 (Research) to validate technical claims
> in raw documents. Populate every field when the value is known. Use `[Needs completion]`
> when the project has not confirmed the value yet.

**Scope:** This file covers the `TelemetryGW_H7` project.

---

## Identity

```yaml
project: TelemetryGW_H7
last_updated: 2026-05-28
maintainer: [Needs completion]
```

---

## Hardware

```yaml
mcu:
  vendor: ST
  family: STM32H7
  part_number: STM32H743ZI
  revision: [Needs completion]

board:
  name: NUCLEO-H743ZI2
  schematic_ref: [Needs completion]

clock:
  hse_mhz: [Needs completion]
  sysclk_mhz: [Needs completion]
  hclk_mhz: [Needs completion]
  apb1_mhz: [Needs completion]
  apb2_mhz: [Needs completion]

memory:
  flash_kb: [Needs completion]
  sram_kb: [Needs completion]
  dtcmram_kb: [Needs completion]
  itcmram_kb: [Needs completion]

cache:
  icache: [Needs completion]
  dcache: enabled
  mpu_regions: [Needs completion]
```

---

## Toolchain

```yaml
toolchain:
  compiler: GCC
  version: [Needs completion]
  ide: [Needs completion]
  build_system: [Needs completion]
  optimization: [Needs completion]
  c_standard: [Needs completion]
  cpp_standard: [Needs completion]
```

---

## Firmware Stack

```yaml
hal:
  library: STM32H7 HAL
  version: 1.11.1
  cube_fw_version: [Needs completion]

rtos:
  name: FreeRTOS
  version: [Needs completion]
  port: [Needs completion]
  config_file: [Needs completion]
  tick_rate_hz: [Needs completion]
  heap_model: [Needs completion]
  total_heap_kb: [Needs completion]

middleware: []
```

---

## Key Peripheral Configuration

```yaml
peripherals:
  - name: USART3
    mode: DMA RX with idle-line detection
    baud: [Needs completion]
    notes: telemetry input path; cache maintenance is required before CPU reads RX buffer
```

---

## Known Constraints & Errata

```yaml
errata: []

constraints:
  - DMA RX buffers on Cortex-M7 must be cache-line aligned before D-Cache maintenance.
  - DMA RX buffers must be invalidated before CPU reads after DMA completion.
```

---

## Validation Checklist (for DocAgent)

- [x] `mcu.part_number` is populated
- [ ] `clock.sysclk_mhz` is populated
- [x] `hal.version` is populated
- [x] `rtos.name` is populated
- [x] At least one `errata` entry exists or explicitly states `errata: []`
