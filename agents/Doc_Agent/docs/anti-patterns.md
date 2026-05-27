# DocAgent — Embedded Systems Anti-Patterns

This file is the reference used by DocAgent during **Step 4 (Extract & Validate)**.
When a pattern in the raw source matches an entry here, DocAgent inserts a `> [!TIP]` callout
in the draft linking to the relevant AP code.

**Format:** Each entry has a short code (`AP-xxx`), a trigger description, and a recommended action.
DocAgent matches by keyword and pattern, not exact text.

---

## AP-001 — Polling in an ISR

**Triggers on:** `while` / `for` loop inside an interrupt handler; `HAL_GetTick()` called from ISR context.

**Problem:** Busy-waiting inside an ISR blocks the CPU, prevents lower-priority interrupts from firing,
and can cause RTOS tick starvation if the loop outlasts one tick period.

**Recommended action:** Move the waiting logic to a task; use a semaphore or event flag released by the ISR.

```c
// Anti-pattern
void USART1_IRQHandler(void) {
    while (!(USART1->ISR & USART_ISR_TXE)); // BLOCKS HERE
    USART1->TDR = next_byte;
}

// Preferred
void USART1_IRQHandler(void) {
    BaseType_t woken;
    xSemaphoreGiveFromISR(tx_sem, &woken);
    portYIELD_FROM_ISR(woken);
}
```

---

## AP-002 — DMA TC/HT interrupt priority collision

**Triggers on:** DMA Transfer Complete (`TC`) or Half-Transfer (`HT`) interrupt mentioned alongside
a peripheral interrupt at the same or lower NVIC priority.

**Problem:** If the DMA TC IRQ priority equals or is numerically higher (lower urgency) than the
peripheral IRQ that depends on the DMA completion, the peripheral handler may re-enter before
DMA bookkeeping is done, causing data corruption or a hang.

**Recommended action:** Set DMA TC/HT priority strictly higher (numerically lower) than the
consuming peripheral ISR. Document the priority assignment in `stack.md`.

---

## AP-003 — HAL_Delay() in RTOS context

**Triggers on:** `HAL_Delay()` called from a FreeRTOS task or callback.

**Problem:** `HAL_Delay()` uses `HAL_GetTick()` which relies on `SysTick`. In an RTOS context,
`SysTick` is owned by the RTOS scheduler. Calling `HAL_Delay()` from a task burns CPU and
may desynchronize the RTOS tick if called before the scheduler starts.

**Recommended action:** Replace with `vTaskDelay(pdMS_TO_TICKS(ms))` inside tasks.
Use `HAL_Delay()` only in pre-scheduler init or bare-metal code.

---

## AP-004 — Cache coherency violation (Cortex-M7)

**Triggers on:** DMA + D-Cache enabled on STM32H7 / STM32F7; buffer declared as a regular array
without `__attribute__((aligned(32)))` or explicit cache maintenance.

**Problem:** The Cortex-M7 D-Cache is write-back by default. DMA reads stale cached data;
CPU reads stale DMA-written data. Symptoms include corrupt DMA transfers, CRC mismatches,
and intermittent data errors that disappear at lower clock speeds.

**Recommended action:**
- Declare DMA buffers in a non-cacheable MPU region, OR
- Call `SCB_CleanDCache_by_Addr()` before DMA TX and `SCB_InvalidateDCache_by_Addr()` after DMA RX.
- Buffer must be 32-byte aligned: `uint8_t buf[SIZE] __attribute__((aligned(32)));`

> [!IMPORTANT]
> This is the most common silent data corruption source on STM32H7. Always verify MPU config
> when porting from F4/F1 to H7.

---

## AP-005 — Stack overflow via large local arrays

**Triggers on:** Local array declared inside a function body > 512 bytes; recursive functions
without explicit depth limit.

**Problem:** Local variables live on the stack. A large local array silently eats stack space.
In RTOS environments each task has its own stack; overflow corrupts adjacent memory without
an immediate fault if the MPU is not configured.

**Recommended action:** Declare large buffers as `static` or allocate from a dedicated memory pool.
Enable the FreeRTOS stack overflow hook (`configCHECK_FOR_STACK_OVERFLOW = 2`).

---

## AP-006 — Peripheral clock not enabled before register access

**Triggers on:** Register write to a peripheral (e.g., `GPIOA->MODER`) without a preceding
`__HAL_RCC_xxx_CLK_ENABLE()` call; Hard Fault at peripheral initialization.

**Problem:** On STM32, all peripheral clocks are gated off at reset. Writing to a peripheral
register before enabling its clock causes a bus fault or silently does nothing, depending on
the bus matrix and fault handling configuration.

**Recommended action:** Always enable the peripheral clock as the first step in any init function.
DocAgent flags any `HAL_xxx_Init()` call sequence where no corresponding `__HAL_RCC_xxx_CLK_ENABLE`
is found in the source.

---

## AP-007 — Magic numbers for timing-critical values

**Triggers on:** Numeric literals (not `#define` or `constexpr`) used for baud rates, prescalers,
timeout values, or register bit masks.

**Problem:** Magic numbers make the intent opaque, make clock-frequency changes dangerous,
and prevent static analysis tools from flagging inconsistencies.

**Recommended action:** Define all timing-critical values as named constants tied to the system
clock (`#define BAUD_115200 (SystemCoreClock / 16 / 115200)`). Document the formula, not just the result.

---

## AP-008 — Shared resource accessed from task and ISR without critical section

**Triggers on:** A global variable or buffer written in an ISR and read in a task (or vice versa)
without `taskENTER_CRITICAL()` / `taskEXIT_CRITICAL()` or an atomic type.

**Problem:** Non-atomic read-modify-write on a shared variable between ISR and task contexts
creates a data race. On Cortex-M, 32-bit aligned reads are atomic, but anything wider
(e.g., `uint64_t`, structs) is not.

**Recommended action:** Use FreeRTOS queues or stream buffers for ISR-to-task communication.
For simple flags, use `volatile` + `__LDREX`/`__STREX` or `atomic_flag`.

---

## AP-009 — printf / semihosting left in production build

**Triggers on:** `printf`, `sprintf`, `semihosting`, `ITM_SendChar` present in source without
a `#ifndef NDEBUG` guard; large `.text` section size noted.

**Problem:** Semihosting halts the CPU waiting for a debugger connection that may never come.
Unguarded `printf` in production bloats flash and introduces timing non-determinism.

**Recommended action:** Wrap all debug output in `#ifdef DEBUG`. Provide a `retarget.c` that
redirects `printf` to a UART or ITM with a compile-time gate.

---

## AP-010 — RTOS task created but never started / scheduler never launched

**Triggers on:** `xTaskCreate()` present but `vTaskStartScheduler()` absent or called conditionally;
`osKernelStart()` inside an `if` block.

**Problem:** Tasks are created but the scheduler never runs; the program falls through to an
infinite loop or undefined behavior.

**Recommended action:** `vTaskStartScheduler()` must be the last call in `main()` and must be
unconditional. If it returns, it means there is insufficient heap — add a `configASSERT(0)` after it.

---

## Usage Note for DocAgent

When a raw source triggers one or more of the above patterns, insert in the draft:

```markdown
> [!TIP]
> Anti-pattern detected: **AP-00X — [Name]**. See `docs/anti-patterns.md` for the recommended fix.
> Verify this pattern has been resolved before promoting to The Hive.
```

Then add the AP code to the `tags` frontmatter field (e.g., `tags: [bug, AP-004, stm32h7]`).
