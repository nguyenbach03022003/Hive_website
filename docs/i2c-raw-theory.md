# Tai lieu raw: Ly thuyet giao thuc I2C

## 1. Tong quan

I2C, viet tat cua Inter-Integrated Circuit, la mot giao thuc truyen thong noi tiep dong bo duoc phat trien de ket noi cac IC tren cung mot bo mach. I2C thuong duoc dung trong cac he thong nhung de giao tiep giua vi dieu khien voi cam bien, EEPROM, RTC, ADC, DAC, man hinh OLED, IC mo rong I/O va nhieu ngoai vi toc do thap den trung binh.

Diem dac trung cua I2C la chi can hai duong tin hieu:

- SDA: Serial Data, duong du lieu hai chieu.
- SCL: Serial Clock, duong xung clock.

Nhieu thiet bi co the dung chung mot cap day SDA va SCL. Moi thiet bi tren bus duoc phan biet bang dia chi rieng.

## 2. Kien truc bus I2C

I2C la bus dang multi-drop, nghia la nhieu thiet bi cung ket noi song song vao hai duong SDA va SCL. Trong he thong co it nhat mot thiet bi dieu khien bus, goi la master hoac controller, va mot hoac nhieu thiet bi bi dieu khien, goi la slave hoac target.

Master co nhiem vu:

- Tao xung clock tren SCL.
- Khoi tao phien truyen bang dieu kien START.
- Chon slave thong qua dia chi.
- Quyet dinh huong truyen: doc hoac ghi.
- Ket thuc phien truyen bang dieu kien STOP.

Slave co nhiem vu:

- Lang nghe dia chi tren bus.
- Phan hoi khi dia chi trung voi dia chi cua no.
- Nhan du lieu tu master hoac gui du lieu ve master.
- Tao ACK/NACK de bao trang thai nhan byte.

I2C ho tro nhieu master tren cung mot bus, nhung trong thuc te nhieu he thong nhung chi dung mot master de don gian hoa thiet ke.

## 3. Dac tinh dien cua SDA va SCL

Hai duong SDA va SCL cua I2C thuong la kieu open-drain hoac open-collector. Dieu nay co nghia la thiet bi chi co the keo duong tin hieu xuong muc LOW, khong chu dong day len muc HIGH. Muc HIGH duoc tao boi dien tro keo len, goi la pull-up resistor.

Nguyen ly:

- Neu khong thiet bi nao keo bus xuong, dien tro pull-up dua tin hieu len HIGH.
- Neu mot hoac nhieu thiet bi keo bus xuong, tin hieu tro thanh LOW.

Cach thiet ke nay giup nhieu thiet bi co the chia se cung mot duong tin hieu ma khong gay xung dot muc ap truc tiep. Neu mot thiet bi muon gui bit 0, no keo SDA xuong LOW. Neu muon gui bit 1, no nha SDA de pull-up keo len HIGH.

Gia tri dien tro pull-up phu thuoc vao dien ap, toc do bus va dien dung bus. Gia tri thuong gap la 4.7 kOhm hoac 10 kOhm cho toc do thap, va co the can gia tri nho hon khi bus nhanh hoac co dien dung lon.

## 4. Muc logic va dien ap

I2C khong co mot muc dien ap co dinh duy nhat. Bus co the hoat dong o 5 V, 3.3 V, 1.8 V hoac muc dien ap khac tuy thiet bi. Tat ca thiet bi tren cung bus phai tuong thich muc logic voi nhau, hoac can dung mach chuyen muc logic.

Vi SDA va SCL duoc keo len bang dien tro pull-up, dien ap muc HIGH cua bus phu thuoc vao nguon ma dien tro pull-up noi toi. Neu vi dieu khien 3.3 V ket noi voi cam bien 5 V, can kiem tra kha nang chiu ap cua chan I/O. Neu khong tuong thich, nen dung level shifter cho I2C.

## 5. Toc do truyen

I2C co nhieu che do toc do:

- Standard-mode: 100 kbit/s.
- Fast-mode: 400 kbit/s.
- Fast-mode Plus: 1 Mbit/s.
- High-speed mode: 3.4 Mbit/s.
- Ultra Fast-mode: 5 Mbit/s, chi ho tro mot chieu va khong phai moi thiet bi deu dung.

Toc do thuc te phu thuoc vao kha nang cua master, slave, dien dung bus, gia tri dien tro pull-up va chieu dai duong truyen. Bus dai, dien dung cao hoac pull-up qua yeu co the lam canh len cham, gay loi doc bit.

## 6. Dieu kien START va STOP

I2C dinh nghia hai dieu kien dac biet de dieu khien phien truyen:

START:

- Xay ra khi SDA chuyen tu HIGH xuong LOW trong luc SCL dang HIGH.
- Bao hieu master bat dau mot giao dich moi.

STOP:

- Xay ra khi SDA chuyen tu LOW len HIGH trong luc SCL dang HIGH.
- Bao hieu master ket thuc giao dich va giai phong bus.

Trong qua trinh truyen du lieu thong thuong, SDA chi duoc thay doi khi SCL dang LOW. Khi SCL dang HIGH, SDA phai on dinh de ben nhan doc bit. Vi vay, thay doi SDA khi SCL HIGH duoc xem la dieu kien dac biet START hoac STOP.

## 7. Frame truyen co ban

Mot giao dich I2C co ban gom:

1. START.
2. Byte dia chi slave kem bit R/W.
3. ACK hoac NACK tu slave.
4. Mot hoac nhieu byte du lieu.
5. ACK hoac NACK sau moi byte.
6. STOP.

Byte du lieu tren I2C duoc truyen theo thu tu bit MSB truoc, tuc bit co trong so cao nhat duoc truyen dau tien.

Sau moi byte 8 bit, ben nhan phai phan hoi o bit thu 9:

- ACK: keo SDA xuong LOW de bao da nhan byte.
- NACK: de SDA o HIGH de bao khong nhan, khong san sang, hoac muon ket thuc.

## 8. Dia chi I2C

I2C pho bien nhat dung dia chi 7 bit. Trong byte dia chi dau tien, 7 bit cao la dia chi slave, bit thap nhat la bit R/W.

Y nghia bit R/W:

- 0: master ghi du lieu vao slave.
- 1: master doc du lieu tu slave.

Vi du voi dia chi 7 bit la 0x50:

- Byte dia chi khi ghi: 0xA0.
- Byte dia chi khi doc: 0xA1.

Ly do la dia chi 0x50 duoc dich trai 1 bit, sau do them bit R/W vao bit cuoi.

I2C cung co che do dia chi 10 bit, nhung it dung hon trong cac he thong thong thuong.

## 9. Ghi du lieu vao slave

Trinh tu ghi co ban:

1. Master tao START.
2. Master gui dia chi slave voi bit R/W = 0.
3. Slave ACK neu nhan dung dia chi.
4. Master gui byte du lieu dau tien.
5. Slave ACK.
6. Master tiep tuc gui cac byte tiep theo neu can.
7. Master tao STOP.

Voi mot so thiet bi nhu EEPROM hoac cam bien co thanh ghi noi bo, byte du lieu dau tien sau dia chi co the la dia chi thanh ghi. Cac byte sau moi la du lieu can ghi.

## 10. Doc du lieu tu slave

Trinh tu doc co ban:

1. Master tao START.
2. Master gui dia chi slave voi bit R/W = 1.
3. Slave ACK.
4. Slave gui byte du lieu.
5. Master ACK neu muon doc tiep.
6. Master NACK sau byte cuoi cung.
7. Master tao STOP.

Master phai tao ACK sau moi byte doc neu muon slave tiep tuc gui du lieu. Khi master muon ket thuc qua trinh doc, master gui NACK sau byte cuoi roi tao STOP.

## 11. Repeated START

Repeated START la dieu kien START duoc tao khi bus chua co STOP. No cho phep master tiep tuc giu quyen dieu khien bus va doi huong truyen hoac doi lenh ma khong giai phong bus.

Repeated START thuong duoc dung khi doc thanh ghi cua cam bien:

1. START.
2. Gui dia chi slave voi bit ghi.
3. Gui dia chi thanh ghi can doc.
4. Repeated START.
5. Gui dia chi slave voi bit doc.
6. Doc du lieu.
7. STOP.

Neu dung STOP giua hai buoc, mot so slave co the reset con tro thanh ghi hoac mot master khac co the chiem bus trong he thong multi-master.

## 12. ACK va NACK

ACK va NACK la co che bat tay quan trong cua I2C.

ACK xay ra khi ben nhan keo SDA xuong LOW trong chu ky clock thu 9. Dieu nay co nghia la byte vua truyen da duoc nhan.

NACK xay ra khi SDA van HIGH trong chu ky clock thu 9. Cac truong hop NACK pho bien:

- Khong co thiet bi nao o dia chi duoc goi.
- Slave dang ban hoac chua san sang.
- Master doc byte cuoi va bao slave dung gui them.
- Loi ket noi hoac sai muc dien ap.
- Sai dia chi do nham lan giua dia chi 7 bit va byte dia chi 8 bit.

## 13. Clock stretching

Clock stretching la co che cho phep slave tam thoi keo SCL xuong LOW de yeu cau master cho them thoi gian. Khi slave chua kip xu ly du lieu, no co the giu SCL LOW. Master phai doi den khi SCL duoc tha ve HIGH moi tiep tuc.

Khong phai moi master hoac bo dieu khien I2C deu ho tro clock stretching tot. Khi lam viec voi thiet bi co clock stretching, can kiem tra tai lieu cua ca master va slave.

## 14. Arbitration trong multi-master

Trong he thong co nhieu master, co the xay ra truong hop hai master cung bat dau truyen. I2C xu ly bang co che arbitration.

Vi bus la open-drain, muc LOW thang muc HIGH. Neu mot master gui bit 1 bang cach tha SDA nhung lai doc thay SDA la LOW, no biet rang co master khac dang gui bit 0. Master thua arbitration phai dung truyen va nha bus.

Co che nay giup tranh xung dot dien va cho phep master co chuoi bit uu tien thap hon tiep tuc dieu khien bus.

## 15. Vai tro cua SCL trong viec lay mau du lieu

SDA phai on dinh khi SCL o muc HIGH. Ben nhan lay mau du lieu trong khoang SCL HIGH. Ben truyen chi nen thay doi SDA khi SCL o muc LOW.

Quy tac:

- SDA thay doi khi SCL LOW: thay doi bit du lieu hop le.
- SDA thay doi khi SCL HIGH: START hoac STOP.

Day la mot trong nhung nguyen tac quan trong nhat khi phan tich waveform I2C bang oscilloscope hoac logic analyzer.

## 16. Dien dung bus va chieu dai day

I2C duoc thiet ke chu yeu cho ket noi tren cung PCB hoac khoang cach ngan. Khi day dai, dien dung bus tang, lam canh len cua SDA va SCL cham hon do tin hieu HIGH phu thuoc vao dien tro pull-up.

Neu canh len qua cham:

- Ben nhan co the doc sai bit.
- Toc do toi da bi giam.
- START, STOP hoac ACK co the khong duoc nhan dien dung.

Cach cai thien:

- Giam toc do bus.
- Giam gia tri dien tro pull-up trong gioi han dong cho phep.
- Rut ngan duong day.
- Giam so thiet bi tren bus.
- Dung buffer hoac extender chuyen dung cho I2C.

## 17. Loi thuong gap khi dung I2C

Sai dia chi:

- Nhieu datasheet ghi dia chi 7 bit, nhung mot so tai lieu cu ghi byte dia chi 8 bit.
- Can xac dinh thu vien dang yeu cau dia chi 7 bit hay byte dia chi da dich trai.

Thieu dien tro pull-up:

- Neu khong co pull-up, SDA va SCL khong len HIGH on dinh.
- Mot so module co san pull-up, nhung khi ghep nhieu module co the lam tong dien tro qua nho.

Sai muc dien ap:

- Thiet bi 3.3 V co the hong neu bi keo len 5 V ma chan khong chiu 5 V.

Bus bi treo:

- Slave co the giu SDA LOW sau khi giao dich bi ngat dot ngot.
- Co the can reset slave, reset bus, hoac tao mot so xung SCL de giai phong SDA.

Clock stretching khong duoc ho tro:

- Mot so master khong cho slave giu SCL LOW qua lau.
- Co the gay timeout hoac doc sai du lieu.

Nhieu pull-up song song:

- Khi nhieu module deu co pull-up, dien tro tuong duong giam.
- Dong keo xuong tang, co the vuot kha nang chan I/O.

## 18. So sanh I2C voi SPI va UART

I2C:

- Can 2 day tin hieu cho nhieu thiet bi.
- Co dia chi thiet bi.
- Toc do trung binh.
- Co ACK/NACK.
- Phu hop cho cam bien va ngoai vi tren cung board.

SPI:

- Can nhieu day hon: SCLK, MOSI, MISO va moi slave thuong can mot chan CS rieng.
- Toc do cao hon I2C.
- Full-duplex.
- Khong co dia chi trong giao thuc co ban.
- Phu hop cho flash, man hinh, ADC toc do cao.

UART:

- Truyen bat dong bo, khong can clock rieng.
- Thuong dung TX va RX.
- Ket noi diem-den-diem la chinh.
- Khong co dia chi mac dinh.
- Phu hop debug serial, module GPS, Bluetooth, giao tiep may tinh.

## 19. Cach doc waveform I2C

Khi xem bang logic analyzer:

1. Tim START: SDA xuong LOW khi SCL HIGH.
2. Doc 8 bit dau tien: 7 bit dia chi va bit R/W.
3. Kiem tra bit ACK thu 9.
4. Doc cac byte du lieu tiep theo.
5. Kiem tra ACK/NACK sau moi byte.
6. Tim STOP: SDA len HIGH khi SCL HIGH.

Neu analyzer bao NACK ngay sau byte dia chi, nen kiem tra:

- Dia chi slave co dung khong.
- Thiet bi co duoc cap nguon khong.
- SDA/SCL co dau noi dung khong.
- Pull-up co ton tai khong.
- Muc dien ap co tuong thich khong.

## 20. Vi du giao dich

Vi du master ghi mot byte 0x2A vao thanh ghi 0x10 cua slave dia chi 0x68:

1. START.
2. Gui 0xD0, vi 0x68 dich trai 1 bit va R/W = 0.
3. Slave ACK.
4. Gui 0x10, la dia chi thanh ghi.
5. Slave ACK.
6. Gui 0x2A, la du lieu.
7. Slave ACK.
8. STOP.

Vi du master doc mot byte tu thanh ghi 0x10 cua slave dia chi 0x68:

1. START.
2. Gui 0xD0, dia chi slave voi R/W = 0.
3. Slave ACK.
4. Gui 0x10, dia chi thanh ghi can doc.
5. Slave ACK.
6. Repeated START.
7. Gui 0xD1, dia chi slave voi R/W = 1.
8. Slave ACK.
9. Slave gui byte du lieu.
10. Master NACK.
11. STOP.

## 21. Ghi chu thiet ke thuc te

Khi thiet ke bus I2C, nen xac dinh:

- Dien ap bus.
- Toc do bus.
- So luong thiet bi.
- Tong dien dung bus.
- Gia tri dien tro pull-up.
- Dia chi cua tung slave.
- Slave nao co clock stretching.
- Thu vien hoac driver dung dia chi 7 bit hay 8 bit.

I2C rat tien loi, nhung de hoat dong on dinh can chu y den ca giao thuc logic va dac tinh dien. Nhieu loi I2C trong thuc te khong nam o code ma nam o dia chi, pull-up, muc dien ap, day noi, hoac thoi gian tin hieu.

## 22. Tom tat ngan

I2C la giao thuc noi tiep dong bo dung hai duong SDA va SCL. Master tao clock va dieu khien giao dich, slave phan hoi theo dia chi. Du lieu duoc gui theo tung byte, MSB truoc, sau moi byte co ACK/NACK. START va STOP duoc nhan dien bang su thay doi cua SDA khi SCL dang HIGH. Vi bus dung open-drain, can dien tro pull-up de tao muc HIGH. Cac yeu to quan trong khi thiet ke gom toc do, dien dung bus, pull-up, muc dien ap, dia chi slave va kha nang clock stretching.
