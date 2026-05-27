# Project Stack: Firmware_V2

## Environment
- **MCU:** STM32H753XI
- **Core Clock:** 480 MHz
- **Toolchain:** GCC ARM Embedded 12.2
- **RTOS:** FreeRTOS v10.4.6
- **Optimization:** -O2

## Architecture Rules
- All UART DMA transfers must use priority level 1 (Medium). Priority 0 (High) is reserved for ADC.
- Cache Management: Explicit cache invalidation/cleaning is required for all DMA buffers mapped to D1/D2 domains.