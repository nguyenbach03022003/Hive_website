# Báo cáo công việc đã thực hiện trong `agents/runtime`

## 1. Mục tiêu hạng mục

Thư mục `agents/runtime` đã được phát triển thành một runtime dùng chung để điều phối 3 agent trong hệ thống HIVE_WEB:

- `Doc_Agent`: tạo bản nháp tài liệu từ raw note.
- `PR_Agent`: review bản nháp, đánh giá chất lượng và yêu cầu làm rõ nếu còn thiếu.
- `Bee_Agent`: nhận synthesis đã được duyệt và thực hiện bước publish/tích hợp sang website.

Ngoài luồng chạy cơ bản, runtime hiện đã hỗ trợ cả chế độ chạy cổ điển (`classic`) và vòng lặp nhiều lượt (`langgraph`) cho Coding/Bee agent.

## 2. Những phần đã làm

### 2.1. Xây dựng runtime hợp nhất cho 3 agent

File [runner.py](C:\Users\hop\Documents\GitHub\Hive_website\agents\runtime\runner.py) hiện là trung tâm điều phối chính, đã triển khai:

- Cấu hình đường dẫn chuẩn cho `raw`, `draft`, `question_draft`, `report`, `synthesis`, `website`.
- CLI thống nhất để chạy các tác vụ `doc`, `pr`, `code`.
- Hỗ trợ chọn engine `classic` hoặc `langgraph` cho tác vụ coding/publish.
- Hỗ trợ nạp cấu hình từ `.env` gốc của repo và `.env` cục bộ trong `agents/runtime`.
- Hỗ trợ `fixture mode` để test agent bằng response mẫu mà không cần gọi model thật.

### 2.2. Bổ sung logic xử lý tài liệu và kiểm tra đầu ra

Trong `runner.py`, hệ thống đã có các nhóm chức năng quan trọng:

- Đọc metadata từ raw note như `Project`, `Chip`, `Toolchain`, `RTOS`, `Author`.
- Tìm kiếm tài liệu liên quan trong repo để tăng ngữ cảnh cho Doc Agent.
- Tìm kiếm dữ liệu từ LLM Wiki API.
- Trích xuất và chuẩn hóa frontmatter của draft/synthesis.
- Đồng bộ câu trả lời phỏng vấn từ `question_draft` vào draft.
- Phát hiện placeholder chưa hoàn tất như `[Needs completion]`.
- Tách và thực thi tool call do PR Agent hoặc Coding Agent sinh ra.
- Sinh report cho quá trình chạy Coding/Bee agent.

Điều này cho thấy runtime không còn là script gọi model đơn giản, mà đã có kiểm tra trạng thái, hậu xử lý nội dung và ràng buộc chất lượng đầu ra.

### 2.3. Triển khai engine LangGraph cho Coding/Bee agent

File [langgraph_engine.py](C:\Users\hop\Documents\GitHub\Hive_website\agents\runtime\langgraph_engine.py) đã bổ sung:

- Mô hình trạng thái `GraphState` để theo dõi nhiều vòng xử lý.
- Cơ chế tạo prompt theo từng lượt dựa trên quan sát mới của repo.
- Vòng lặp đóng giữa model output, tool call, ghi file, xác minh và quyết định tiếp tục/dừng.
- Cơ chế `STATUS: CONTINUE` và `STATUS: COMPLETE`.
- Ghi lại state/report để theo dõi quá trình publish nhiều bước.
- Fallback publish sang website khi cần.

Đây là phần nâng cấp đáng kể so với cách chạy một lượt, vì cho phép Coding Agent quan sát kết quả rồi tự sửa tiếp ở vòng sau.

### 2.4. Bổ sung công cụ trace để debug prompt/response

File [trace_agent.py](C:\Users\hop\Documents\GitHub\Hive_website\agents\runtime\trace_agent.py) đã được thêm mới để:

- Bọc client thật bằng `TracingClient`.
- Ghi lại từng request/response ở dạng JSON.
- Lưu manifest của mỗi run.
- Theo dõi live thư mục trace bằng chế độ `--watch`.
- Hỗ trợ GUI desktop để xem trace trực quan.

Kết quả là có thể kiểm tra chính xác model đã nhận prompt gì và trả về gì, rất hữu ích khi debug prompt, audit chất lượng agent và phân tích lỗi workflow.

### 2.5. Hoàn thiện tài liệu sử dụng và phụ thuộc

Các file [README.md](C:\Users\hop\Documents\GitHub\Hive_website\agents\runtime\README.md), [requirements.txt](C:\Users\hop\Documents\GitHub\Hive_website\agents\runtime\requirements.txt), [sample_stack.md](C:\Users\hop\Documents\GitHub\Hive_website\agents\runtime\sample_stack.md) đã thể hiện:

- Hướng dẫn setup và chạy CLI.
- Mô tả đường đi dữ liệu trong runtime.
- Ví dụ chạy Doc/PR/Bee agent.
- Ví dụ trace và watcher mode.
- Khai báo các dependency chính: `openai`, `python-dotenv`, `mysql-connector-python`, `langgraph`.

## 3. Kết quả đầu ra đã tạo được

Runtime không chỉ được viết xong mà đã chạy ra kết quả thực tế trong `workspace`.

### 3.1. Draft và question draft

Đã sinh các bản nháp và câu hỏi làm rõ, tiêu biểu:

- `workspace/wiki/private/_draft/2026-05-28-uart-dma-cache-invalidate.md`
- `workspace/wiki/private/_draft/2026-05-28-i2c-bus-recovery-timeout.md`
- `workspace/wiki/private/question_draft/2026-05-28-uart-dma-cache-invalidate-questions.md`
- `workspace/wiki/private/question_draft/2026-05-28-i2c-bus-recovery-timeout-questions.md`

Điều này chứng minh luồng Doc Agent và bước sinh câu hỏi bổ sung đã hoạt động.

### 3.2. Review report của PR Agent

Đã có các báo cáo review như:

- `workspace/report/review_report_2026-05-28-uart-dma-cache-invalidate.md`
- `workspace/report/review_report_2026-05-28-i2c-bus-recovery-timeout.md`

Trong đó:

- Case `uart-dma-cache-invalidate` đã đạt `PASS` sau khi tích hợp đủ evidence/phần còn thiếu.
- Case `i2c-bus-recovery-timeout` đang ở trạng thái `CLARIFY` vì còn thiếu thông tin về thời điểm lỗi xuất hiện lần đầu và version HAL chính xác.

Điều này cho thấy quy trình review tự động đã phân loại được note đủ điều kiện publish và note cần hỏi thêm.

### 3.3. Synthesis và publish knowledge

Đã tạo được synthesis/canonical note và nội dung knowledge liên quan, ví dụ:

- `workspace/wiki/synthesis/2026-05-28-uart-dma-cache-invalidate.md`
- `workspace/wiki/synthesis/2026-05-28-telemetrygw-h7-project.md`

Đồng thời Bee/Coding agent đã sinh report publish:

- `workspace/report/coding_report_2026-05-28-uart-dma-cache-invalidate.md`

Report này ghi nhận:

- trạng thái `COMPLETE`
- đã publish page kiến thức
- đã tạo output tại `apps/website/knowledge/uart-dma-rx-stale-data-due-to-missing-d-cache-invalidation-on-stm32h743/index.html`

Như vậy workflow đã đi xuyên suốt từ note thô đến review và publish website.

### 3.4. Dữ liệu trace và handoff

Ngoài output nội dung, hệ thống còn tạo:

- `workspace/report/hive_handoff_2026-05-28-uart-dma-cache-invalidate.json`
- `workspace/report/hive_ingestion_2026-05-28-uart-dma-cache-invalidate.md`
- thư mục `workspace/report/agent_traces/`

Đây là phần quan trọng để kiểm toán luồng xử lý giữa các agent và phục vụ debug sau này.

## 4. Đánh giá hiện trạng

Các phần cốt lõi của runtime đã hoàn thành ở mức dùng được:

- Có CLI hợp nhất cho 3 agent.
- Có xử lý prompt/context/output tương đối đầy đủ.
- Có engine nhiều vòng cho coding workflow.
- Có trace để theo dõi request/response thật.
- Đã chạy ra sản phẩm thực tế trong `workspace` và `apps/website`.

Tuy nhiên vẫn còn một số điểm cần tiếp tục hoàn thiện:

- Một số draft vẫn cần người dùng trả lời thêm để đạt `PASS`.
- Một số project stack còn thiếu dữ liệu chi tiết, nên confidence chưa thể cao tuyệt đối.
- Cần bổ sung thêm test tự động cho các hàm parse, sync draft và tool-call execution.
- Thư mục `__pycache__` đang xuất hiện trong runtime, nên loại khỏi báo cáo/bản phát hành nếu cần giữ repo sạch.

## 5. Kết luận

Tính đến ngày `2026-05-28`, thư mục `agents/runtime` đã được phát triển từ mức script điều phối cơ bản thành một runtime đa agent tương đối hoàn chỉnh, có khả năng:

- tiếp nhận raw note,
- tạo draft,
- review và yêu cầu làm rõ,
- chuẩn hóa thành synthesis,
- publish sang website,
- đồng thời lưu trace và report cho toàn bộ quá trình.

Đây là phần nền tảng quan trọng để vận hành quy trình tài liệu hóa tri thức kỹ thuật theo hướng bán tự động hoặc tự động trong HIVE_WEB.
