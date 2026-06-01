# Bao cao cong viec - Hang muc 2

Ngay bao cao: 2026-05-28

## 1. Pham vi thuc hien

Hang muc 2 moi dung o muc xay dung lop harness cho cac agent va tao moi truong runner/tool de thu nghiem tren demo website HIVE_WEB. Phan nay chua duoc xem la mot he thong agent hoan chinh dua vao van hanh thuc te.

Pham vi da lam gom:

- Xay dung harness cho 4 agent: `Doc_Agent`, `PR_Agent`, `Hive_Agent`, `Bee_Agent`.
- Xay dung runner co mot so tool can thiet de doc/ghi file, nap prompt, goi model, xu ly output va luu report.
- Tao demo workflow tren website de kiem tra luong xu ly tai lieu noi bo.
- Tao mot so artifact mau trong `workspace/` de kiem thu pipeline.

## 2. Cac phan da xay dung

### 2.1. Lop harness cho 4 agent

Da tao cau truc harness rieng cho tung agent trong thu muc `agents/`:

- `Doc_Agent`: dinh nghia cach chuyen raw note thanh ban draft co cau truc.
- `PR_Agent`: dinh nghia cach review draft, dua ra verdict `PASS`, `CLARIFY`, hoac `FAIL`.
- `Hive_Agent`: dinh nghia vai tro staging note da duyet vao `llm_wiki` va tao handoff cho `Bee_Agent`.
- `Bee_Agent`: dinh nghia vai tro publish noi dung da duyet sang knowledge website.

Moi harness da co cac thanh phan chinh nhu operating instructions, config, destination contract, conventions, tool contract va template lien quan. Day la lop mo ta hanh vi, ranh gioi trach nhiem va quy tac dau ra cho tung agent.

### 2.2. Runner va mot so tool thu nghiem

Da xay dung `agents/runtime/runner.py` lam runner thu nghiem cho cac agent. Runner hien co mot so chuc nang:

- Nap cau hinh va prompt tu cac harness.
- Chay agent theo CLI voi cac mode nhu `doc`, `pr`, `hive`, `bee_agent`.
- Doc raw note, draft, synthesis va mot so file ngu canh trong repo.
- Parse output tu model.
- Thuc thi mot so tool call dang JSON fence nhu `pr_agent_tool`, `coding_agent_tool`, `hive_agent_tool`.
- Ghi draft, question file, synthesis, ingestion report, handoff JSON va publish report.
- Ho tro fixture mode de test bang response mau ma khong can goi model that.

Runner nay moi la cong cu dieu phoi va kiem thu cuc bo. No chua phai mot runtime agent san xuat hoan chinh.

### 2.3. Cong cu trace va debug

Da xay dung `agents/runtime/trace_agent.py` de boc qua trinh goi agent va luu lai request/response:

- Luu system prompt va user message.
- Luu response cua model.
- Tao manifest cho tung lan chay.
- Ho tro xem trace de debug prompt va hanh vi agent.

Phan trace giup kiem tra agent da nhan dung harness/context hay chua va ho tro chinh sua prompt trong qua trinh thu nghiem.

### 2.4. Demo workflow tren website

Da tao demo website/workflow de thu luong xu ly tai lieu:

- Tao case tu raw note.
- Chay `Doc_Agent` de sinh draft.
- Chay `PR_Agent` de review va tao question neu can.
- Approve note sau khi dat dieu kien.
- Chay `Hive_Agent` de staging/handoff.
- Chay `Bee_Agent` de publish ra knowledge page.

Website hien dong vai tro demo/test workflow, giup quan sat cac buoc agent va artifact sinh ra. Day chua phai san pham hoan thien cho nguoi dung cuoi.

## 3. Ket qua thu nghiem

Da tao duoc mot so artifact mau trong `workspace/`, bao gom:

- Raw note trong `workspace/raw/`.
- Draft trong `workspace/wiki/private/_draft/`.
- Question draft trong `workspace/wiki/private/question_draft/`.
- Synthesis note trong `workspace/wiki/synthesis/`.
- Review report trong `workspace/report/`.
- Hive ingestion report va handoff JSON trong `workspace/report/`.
- Mot so knowledge page demo trong `apps/website/knowledge/`.
- Trace request/response trong `workspace/report/agent_traces/`.

Nhung artifact nay dung de chung minh runner va demo workflow co the chay qua cac buoc co ban. Chung chua nen duoc xem la bang chung he thong da hoan thien day du.

## 4. Danh gia hien trang

Trang thai hien tai:

- Da co khung harness cho 4 agent.
- Da co runner thu nghiem co kha nang nap harness, goi model va thuc thi mot so tool.
- Da co demo website de test luong tu raw note den publish knowledge page.
- Da co trace/debug de quan sat prompt va response.

Gioi han hien tai:

- Logic agent van con phu thuoc nhieu vao runner va host guardrail.
- Tool set moi o muc can thiet cho demo, chua duoc chuan hoa thanh API/onboarding san xuat.
- Chua co bo test tu dong day du cho parse, validation, tool execution va workflow end-to-end.
- Chua co co che quan ly loi, retry, permission, audit va rollback hoan chinh.
- Cac agent moi duoc kiem thu tren mot website demo, chua duoc tach thanh nen tang dung chung.

## 5. Ket luan

Hang muc 2 da hoan thanh o muc xay dung nen tang thu nghiem: co harness cho 4 agent, co runner voi mot so tool, co trace/debug va co demo website de kiem tra workflow.

Ket qua nay la buoc dau de danh gia kien truc multi-agent cho HIVE_WEB. Buoc tiep theo can tap trung vao chuan hoa runner, bo sung test, lam ro ranh gioi tool/agent, va hoan thien co che van hanh truoc khi xem day la mot he thong agent hoan chinh.
