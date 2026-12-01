# Kế hoạch nâng cấp Photobooth UI/UX — Kiosk & Admin

**Phiên bản:** 1.1 — Continuous Kiosk Mode  
**Phạm vi:** Thiết kế lại frontend và phân tách giao diện vận hành với trải nghiệm khách hàng.  
**Trạng thái:** Đã cập nhật source cho Continuous Kiosk Mode; chưa nghiệm thu runtime.

## 1. Mục tiêu

- Thiết kế lại giao diện theo hướng kiosk touchscreen chuyên nghiệp, phù hợp với photobooth đám cưới, sinh nhật và sự kiện thương mại.
- Chỉ tổ chức ứng dụng thành **hai khu vực giao diện**: Admin UI và Booth UI (tích hợp Guest UI).
- Người vận hành đăng nhập tại Admin UI, kiểm tra thiết bị và nhấn **Bắt đầu phiên** một lần để mở Booth Run. Khách tự bắt đầu từng Photo Session từ Welcome; sau khi hoàn tất, kiosk tiếp tục phục vụ khách tiếp theo. Chỉ thao tác **Kết thúc phiên** có xác thực mới đưa ứng dụng về Admin.
- Booth UI bao gồm toàn bộ trải nghiệm chọn bố cục, chụp ảnh, chọn màu, làm đẹp, chọn khung, duyệt, in và nhận ảnh QR. Trang nhận ảnh trên điện thoại thuộc cùng hệ thiết kế Booth UI, không phải một khu vực quản trị thứ ba.
- Tận dụng backend, API, database, session state machine, camera adapter, LUT, Beauty Engine, image renderer, print job và cơ chế chia sẻ hiện tại.
- Không làm mất các chức năng đã hoạt động; duy trì khả năng vận hành offline và chia sẻ ảnh qua mạng LAN.

### 1.1. Ngoài phạm vi

- Không viết lại backend hoặc chuyển sang React/Vue chỉ để thay đổi giao diện.
- Không thay đổi thuật toán xử lý ảnh, LUT hoặc Beauty Engine.
- Không phát triển Beauty Preview realtime mới trong đợt này. Nếu preview chưa áp dụng Beauty, hiển thị thông báo rõ ràng.
- Không bổ sung thanh toán, upload cloud hoặc hệ thống quản lý nhiều booth từ xa.
- Không tạo API quản trị mới nếu chưa đánh giá khả năng tái sử dụng API hiện có.

## 2. Hiện trạng và căn cứ triển khai

Kế hoạch dựa trên các file đã được phân tích ở lượt trước:

| File | Chức năng hiện tại |
|---|---|
| `custom/public/index.php` | Login, workspace, wizard 5 bước, history, settings, template/LUT admin, modal |
| `custom/public/assets/js/operator.js` | UI state, chuyển bước, capture/retake, preview, finalize, in và QR |
| `custom/public/assets/css/operator.css` | Theme tím, responsive và các override theo viewport |
| `custom/public/assets/js/browser-camera.js` | Camera trình duyệt và LUT canvas |
| `custom/public/assets/js/dcc-camera.js` | Live view và điều khiển digiCamControl |
| `custom/public/guest.php` | Guest listener riêng cho share/download |
| `custom/src/Http/HttpKernel.php` | API routing và guest listener |
| `custom/src/Session/SessionService.php` | Trạng thái phiên, khóa layout, capture, render, finalize, reopen, close |
| `custom/src/Event/EventSettings.php` | Cấu hình sự kiện |
| `custom/src/Printer/PrintService.php` | Quản lý lệnh in |
| `custom/src/Share/ShareService.php` | Chia sẻ ảnh cuối qua QR/token |
| `custom/desktop/` | Electron runtime, setup và packaging |
| `custom/tests/browser/wizard.spec.mjs` | Test wizard, layout, viewport 1366×768 và 1920×1080 |
| `custom/tests/browser/operator.spec.mjs` | Kiểm thử chức năng operator |

Các đường dẫn, hành vi và API cần được kiểm tra lại trên revision hiện hành trước khi sửa code. Hiện chưa có xác minh runtime mới, chưa chạy bộ test repository hoặc thử phần cứng thật.

## 3. Kiến trúc mục tiêu: hai khu vực giao diện

### Vòng đời Continuous Kiosk

```mermaid
flowchart TD
    A[Admin UI - đăng nhập và bàn vận hành] --> B[Kiểm tra thiết bị / sự kiện]
    B --> C[Bắt đầu Booth Run]
    C --> D[Welcome - Kiosk fullscreen]
    D --> E[Khách nhấn Bắt đầu chụp]
    E --> F[Tạo hoặc khôi phục Photo Session]
    F --> G[Layout / Capture / Filter / Template]
    G --> H[Review]
    H --> I[In & QR]
    I --> J[Guest Download trên điện thoại]
    I --> K[Hoàn tất lượt chụp]
    K --> L[Close Photo Session]
    L --> M[Cảm ơn - 3 giây]
    M --> D
    D --> N[Kết thúc phiên]
    N --> O[Xác thực Operator]
    O --> A
```

Booth Run là trạng thái vận hành kiosk trên ứng dụng (marker localStorage, không phải quyền xác thực), không phải bản ghi Photo Session. Mỗi Photo Session có ID, ảnh, lựa chọn, lịch sử in và QR riêng ở backend. Khôi phục luôn kiểm tra active session từ server. Không thêm bảng database hay API thay đổi state cho Booth Run. Mô hình hiện tại dành cho một kiosk/operator tại một origin/profile trình duyệt; không đồng bộ Booth Run trên nhiều máy.

### 3.1. Phân chia chức năng

| Hạng mục | Admin UI | Booth UI tích hợp Guest UI |
|---|---|---|
| Đối tượng | Operator, admin | Khách chụp và khách nhận ảnh |
| Thiết bị | PC/laptop hoặc cùng máy kiosk | Touchscreen; điện thoại cho trang QR |
| Xác thực | Bắt buộc, phân quyền server | Kiosk dùng quyền phiên vận hành; trang QR chỉ dùng share token |
| Giao diện | Dashboard, sidebar, bảng dữ liệu | Fullscreen, thao tác lớn, ít nội dung kỹ thuật |
| Bắt đầu phiên | Mở hoặc khôi phục Booth Run | Welcome tạo Photo Session khi khách bắt đầu chụp |
| Chụp và chỉnh ảnh | Không thực hiện trực tiếp trong dashboard | Có |
| Duyệt, in, QR | Quản lý/in lại theo quyền | Có trong phiên đang hoạt động |
| Cài đặt sự kiện, LUT, template | Có theo quyền | Chỉ chọn nội dung được phép dùng |
| Lịch sử các phiên khác | Có theo quyền | Không |
| Nhận ảnh trên điện thoại | Không | Trang download thuộc Booth UI |

**Nguyên tắc quan trọng:** Gộp Booth UI và Guest UI về mặt sản phẩm, nhận diện và cấu trúc frontend; không gộp quyền truy cập. Guest listener tiếp tục chỉ phục vụ các endpoint share/download được phép. Không đưa token xác thực operator, cookie quản trị hoặc API tạo phiên/in ảnh sang trang nhận ảnh công khai.

### 3.2. Routing đề xuất

| Đường dẫn | Vai trò |
|---|---|
| `/` | Điều hướng về Admin UI hoặc login, nếu có phiên đang mở thì đề xuất tiếp tục |
| `/login` | Xác thực operator/admin |
| `/admin` | Dashboard / bàn vận hành |
| `/admin/events` | Cài đặt sự kiện |
| `/admin/history` | Lịch sử phiên và print job |
| `/admin/templates` | Thư viện template |
| `/admin/filters` | Thư viện LUT |
| `/admin/health` | Trạng thái thiết bị và dịch vụ |
| `/booth` | Welcome, wizard và cảm ơn trong Booth Run liên tục |
| `/share/{token}` | Trang nhận ảnh mobile, thuộc cùng Booth UI về thiết kế |
| `/share/{token}/download` | Tải ảnh cuối theo quyền share token |
| `/custom/api/*` | Giữ API contract hiện tại; thêm GET `/custom/api/event/branding` chỉ đọc cho operator đã xác thực |

- URL trên là mục tiêu thiết kế, cần kiểm tra router PHP, Apache, Electron và cấu hình deploy trước khi triển khai.
- Giữ tương thích các đường dẫn cũ `/custom`, `/index.php` và launcher hiện có trong giai đoạn migration; tránh tự động redirect làm mất phiên đang mở.
- Không đặt session ID, admin token hay bí mật xác thực trong query string để chuyển giao diện.
- Các view PHP nội bộ phải được router kiểm soát, không để truy cập trực tiếp bypass authentication.

## 4. Luồng vận hành chi tiết

### 4.1. Bắt đầu phiên từ Admin

1. Operator đăng nhập và kiểm tra sự kiện, camera, máy in, worker.
2. Nhấn **Bắt đầu phiên**: đọc active Photo Session và branding, mở Booth Run ở `/booth`; không tạo Photo Session nếu chưa có khách.
3. Nếu server đã có active Photo Session, khôi phục đúng bước và job đang chạy. Nếu không, hiển thị Welcome.
4. Welcome dùng logo/banner, tên, màu sự kiện từ endpoint đọc branding đã xác thực; không mở Live View.
5. Khách nhấn **Bắt đầu chụp**: kiểm tra active session, chỉ gọi POST tạo lượt khi chưa có, vô hiệu hóa thao tác trùng trong request. Sau khi nhận session và catalog hợp lệ mới mở Layout.
6. Nếu tạo lượt thất bại, giữ Welcome và hiển thị lỗi. Nếu kết quả không chắc chắn, kiểm tra active session trước khi thử lại.

### 4.2. Luồng khách chụp ảnh

| Bước | Trang | Hành động chính |
|---|---|---|
| 1 | Chọn bố cục | Chọn số ảnh và layout |
| 2 | Chụp ảnh | Live View lớn, countdown, chụp tự động; thumbnail chỉ đọc |
| 3 | Filter & Beauty | Chọn LUT và preset làm đẹp |
| 4 | Chọn template | Chọn khung tương thích |
| 5 | Duyệt ảnh | Kiểm tra bản render, đổi lựa chọn hoặc chọn ảnh cần retake |
| 6 | In & QR | In thủ công, quét QR, hoàn tất lượt chụp |

### 4.3. Hoàn tất lượt chụp và kết thúc phiên vận hành

- **Hoàn tất lượt chụp** gọi API close Photo Session, chỉ chuyển khi thành công; không xóa dữ liệu lịch sử, final asset, QR đã cấp hoặc print job.
- Reset state/preview/QR/print context và tài nguyên camera của khách trước; màn hình cảm ơn 3 giây (có nút Tiếp tục), sau đó về Welcome. Không xác thực hoặc tạo lượt mới tự động.
- Chỉ **Kết thúc phiên** + xác thực thành công mới xóa marker kiosk, thoát fullscreen và quay về Admin.
- Nếu còn lượt chưa hoàn tất, yêu cầu hoàn tất hoặc xác nhận rõ việc hủy lượt đúng ID. Hủy chỉ dùng API cancel ở trạng thái hợp lệ, không có content job hoặc print job đang xử lý/UNKNOWN. Với FINALIZED yêu cầu hoàn tất lượt.
- Giữ quyền backend, CSRF, revision, idempotency. Không tự hủy hoặc gửi lại lệnh in; các lệnh in của lượt đã đóng tiếp tục được quản lý trong lịch sử.
- Reload khi Welcome/cảm ơn khôi phục Welcome; nếu có active session thì khôi phục từ server. Khi hết hạn xác thực giữ marker và yêu cầu đăng nhập lại để tiếp tục.

## 5. Design System — Kiosk touchscreen

### 5.1. Nhận diện mặc định

Dựa trên concept mockup trước: nền kem, tím mận, tối giản, cao cấp. Màu và branding của sự kiện có thể ghi đè có kiểm soát trong Booth UI và trang QR; Admin UI giữ theme trung tính, ổn định.

| Token | Giá trị đề xuất |
|---|---|
| `--color-primary` | `#743C70` |
| `--color-background` | `#F7F4F1` |
| `--color-surface` | `#FFFFFF` |
| `--color-text` | `#291E2C` |
| `--color-text-muted` | `#655963` |
| `--color-accent` | `#F3E8F1` |
| `--color-success` | `#2F785A` |
| `--color-warning` | `#9A6415` |
| `--color-error` | `#B63E49` |

- Font chính: Be Vietnam Pro; tiêu đề có thể dùng Plus Jakarta Sans, ưu tiên tài nguyên font local đã có.
- Không phụ thuộc CDN hoặc Internet để tải font/icon/ảnh giao diện.
- Kiểm tra độ tương phản theo WCAG AA; không dùng màu là dấu hiệu trạng thái duy nhất.
- Typography kiosk: tiêu đề 32–40px, nội dung 16–20px, CTA 20–24px, countdown 100–160px; co giãn theo viewport.
- Spacing theo hệ 4/8px; bán kính card 12–20px; giảm gradient, bóng đổ và animation không cần thiết.

### 5.2. Quy chuẩn touchscreen

| Hạng mục | Tiêu chí |
|---|---|
| Độ phân giải desktop chính | 1920×1080 và 1366×768 |
| Touch target | Tối thiểu 48×48 CSS px; CTA chính 56–64px hoặc lớn hơn |
| Khoảng cách thao tác | Mục tiêu ≥12px giữa các nút chính |
| Điều hướng | Nút Quay lại/Tiếp tục cố định; không phụ thuộc hover |
| Scroll | Không cuộn toàn trang trong wizard ở hai viewport mục tiêu; danh sách dài cuộn trong vùng riêng |
| Stepper | Hiển thị bước hiện tại, bước đã hoàn thành và bước bị khóa |
| Phản hồi thao tác | Selected, pressed, busy, disabled, error, focus rõ ràng |
| Chống thao tác trùng | Khóa CTA trong request/job; idempotency tại server |
| Accessibility | Focus bàn phím, nhãn aria, hỗ trợ reduced motion, status bằng chữ/icon |
| Responsive mobile QR | 320–430px chiều rộng mục tiêu, ảnh không bị cắt, nút tải dễ chạm |

### 5.3. Thành phần dùng chung

- `ThemeTokens`, `BaseStyles`, `Button`, `ChoiceCard`, `StatusIndicator`, `Toast`, `ConfirmDialog`, `LoadingOverlay`, `EmptyState`, `ErrorState`.
- `BoothShell`, `BoothHeader`, `WizardStepper`, `StickyFooter`, `PhotoPreview`, `CameraPreview`, `CountdownOverlay`, `QRDisplay`.
- `AdminShell`, `AdminSidebar`, `DataTable`, `MetricCard`, `DeviceStatusCard`, `SettingsForm`.
- `GuestDownloadView` dùng chung token, logo, typography và quy tắc hiển thị ảnh với Booth, nhưng chỉ load asset và code tối thiểu cần cho download.

## 6. Thiết kế các màn hình Booth UI

### 6.1. Layout Selection

```text
┌──────────────────────────────────────────────────────────────┐
│ Logo / Tên sự kiện                 1 / 6 · Chọn bố cục       │
├──────────────────────────────────────────────────────────────┤
│                   Chọn bố cục yêu thích                      │
│    [Single]     [Strip 3]     [Postcard 3]      [Grid 4]       │
│     1 ảnh        3 ảnh         3 ảnh            4 ảnh         │
│                                                              │
├──────────────────────────────────────────────────────────────┤
│  Quay lại (operator nếu hủy)             [Bắt đầu chụp →]    │
└──────────────────────────────────────────────────────────────┘
```

- Tái sử dụng `single`, `strip-three`, `postcard-three`, `grid-four`.
- Card lớn, hiển thị số ảnh và preview bố cục. Chỉ cho chọn layout có template tương thích với cấu hình sự kiện.
- Giữ nguyên cơ chế khóa layout khi bắt đầu capture.
- Không để thao tác Quay lại lộ dashboard hoặc vô tình hủy session. Hủy phiên là thao tác có xác nhận và quyền operator.

### 6.2. Capture — Digital Mirror

```text
┌──────────────────────────────────────────────────────────────┐
│ Tên sự kiện               2 / 6 · Chụp ảnh                  │
├────────────────────────────────────────────────────┬─────────┤
│                                                    │ 2/4 ảnh │
│                                                    │ [Ảnh 1] │
│                   LIVE VIEW                        │ [Ảnh 2] │
│             Crop guide / Countdown                 │ [Ảnh 3] │
│                                                    │ [Ảnh 4] │
├────────────────────────────────────────────────────┴─────────┤
│ Quay lại                        [Chụp ảnh / Tiếp tục →]     │
└──────────────────────────────────────────────────────────────┘
```

- Live View chiếm mục tiêu 85–90% chiều rộng vùng nội dung ở 1366×768 và 1920×1080; ảnh giữ tỷ lệ (contain), không kéo giãn/cắt sai crop guide.
- Dải thumbnail 10–15% chiều rộng, chỉ xem ảnh và trạng thái; không có nút Retake hay click ảnh để chụp.
- Một CTA chụp tự động các slot còn thiếu; sau khi đủ ảnh chuyển CTA Tiếp tục. Countdown lớn ở giữa Live View.
- Retake được khởi tạo ở Review qua picker chọn slot, sau đó dùng cùng nút Chụp ảnh trong Capture. Không xóa API retake.
- Công cụ camera kỹ thuật nằm trong mục thu gọn; giữ retry khi lỗi camera, không tự chụp lại khi lỗi.
- Dừng live view khi rời bước chụp, giữa hai lượt hoặc thoát kiosk. Không giả định mọi adapter hỗ trợ Live View.

### 6.3. Filter & Beauty

- Preview ảnh ghép lớn bên trái; filter và Beauty preset bên phải.
- Ưu tiên một số filter gợi ý, phần còn lại trong danh sách cuộn/tìm kiếm; phân loại Korean, Film, Vintage, Natural nếu metadata hỗ trợ.
- Hiển thị preset Tắt, Tự nhiên, Mềm mại, Hàn Quốc. Tham số nâng cao nằm trong mục thu gọn dành cho operator nếu cần.
- Tái sử dụng LUT canvas/cache hiện tại; không chỉnh sửa ảnh gốc.
- `paintSample()` hiện được xác định là áp dụng LUT, crop, overlay và chữ nhưng chưa áp Beauty. Phải ghi rõ **Làm đẹp sẽ được áp dụng khi dựng ảnh** nếu chưa có preview tương đương.
- Chống race condition khi chọn filter nhanh; chỉ hiển thị kết quả preview tương ứng với lựa chọn mới nhất.

### 6.4. Template Selection

- Preview bản ảnh ghép bên trái; gallery frame bên phải, lọc theo layout và chủ đề sự kiện hiện tại.
- Hiển thị tên mẫu, trạng thái chọn, các nhóm phù hợp nếu có metadata. Không mở danh sách template admin tại kiosk.
- Giữ chữ tự động theo event snapshot (tên, ngày, lời chúc).
- Bảo đảm ảnh preview không bị méo; dùng cùng quy tắc crop và tỷ lệ giấy với renderer.

### 6.5. Review

- Preview render từ backend với kích thước lớn, thông tin lựa chọn ngắn gọn.
- Các nút sửa filter, template, chụp lại từng ảnh, và CTA **Duyệt ảnh**.
- Chỉ cho duyệt khi bản render hiện tại đã hoàn thành, preview tải thành công, không có active job gây xung đột.
- Hiển thị tiến độ render/Beauty và cảnh báo khi Beauty fallback hoặc thất bại một phần.
- Không hiển thị chức năng in ảnh trước khi ảnh đã được finalize.

### 6.6. Print & QR

```text
┌──────────────────────────────────────────────────────────────┐
│                  Ảnh của bạn đã sẵn sàng!                    │
├──────────────────────────┬───────────────────────────────────┤
│                          │ In ảnh: [−] 1 [+]                │
│    FINAL PHOTO           │ [In ảnh] · Xác nhận số bản        │
│                          │                                   │
│                          │ QR nhận ảnh                       │
│                          │ [ QR THẬT ]  Quét để tải ảnh      │
│                          │ Trạng thái in                     │
├──────────────────────────┴───────────────────────────────────┤
│                   [Hoàn tất lượt chụp]                      │
└──────────────────────────────────────────────────────────────┘
```

- Chỉ dùng final asset đã được duyệt; bản in và QR trỏ đúng ảnh đó.
- In thủ công, chọn số bản trong giới hạn backend (hiện có giới hạn 1–10/lần và quota sự kiện).
- Xác nhận in, hiển thị queued/processing/completed/error/unknown theo trạng thái thật; không báo đã in nếu chưa xác định kết quả.
- Nếu trạng thái UNKNOWN, hướng dẫn operator đối chiếu máy in và giấy trước khi in lại; không tự động gửi lệnh in trùng.
- Hiển thị QR đã cấp và thời hạn nếu còn hiệu lực. Chỉ tạo QR mới khi cần, theo chính sách share hiện hành; kiểm tra hành vi `issueShare()` trước khi sửa.
- Nếu QR lỗi nhưng finalize đã thành công, giữ final asset và cho thử tạo QR lại; không buộc render/finalize lại.
- Khi retake sau finalize, giữ cơ chế reopen, print job guard và chính sách ảnh/QR cũ của backend hiện tại.

### 6.7. Guest Download — thuộc Booth UI

- Trang mobile từ QR sử dụng cùng logo, màu, font và nhận diện sự kiện.
- Hiển thị ảnh ghép cuối, nút **Tải ảnh về máy**, thời hạn chia sẻ hoặc thông báo link không còn hiệu lực.
- Tải đúng file final chất lượng đầy đủ, không tải canvas preview.
- Thử trên Safari iOS và Chrome Android; hướng dẫn lưu ảnh phù hợp nếu trình duyệt không hỗ trợ một cơ chế download trực tiếp.
- Không có menu admin, danh sách khách, session khác, nút chụp hay in.
- Duy trì guest listener và kiểm tra token hết hạn/thu hồi, rate limit và access control server-side. Không cấp thêm quyền chỉ vì dùng cùng tên Booth UI.

## 7. Thiết kế Admin UI

### 7.1. Dashboard / Bàn vận hành — màn hình mặc định

```text
┌────────────────┬─────────────────────────────────────────────┐
│ PHOTOBOOTH     │ Tổng quan sự kiện           Operator        │
│                │ [Phiên hôm nay] [Đã in] [Hạn mức còn lại]   │
│ Tổng quan      │                                             │
│ Sự kiện        │ Camera | Máy in | Worker | Dung lượng        │
│ Lịch sử        │                                             │
│ Template       │ Phiên hiện tại / trạng thái                 │
│ Filter LUT     │                                             │
│ Hệ thống       │              [ BẮT ĐẦU PHIÊN ]              │
│                │                                             │
│ Đăng xuất      │ Phiên gần đây / cảnh báo cần xử lý          │
└────────────────┴─────────────────────────────────────────────┘
```

- Nút **Bắt đầu phiên** mở Welcome mà không tạo lượt chụp; nếu có Photo Session đang mở, hiển thị **Khôi phục lượt chụp**.
- Tách trạng thái thiết bị bắt buộc cho capture khỏi cảnh báo không chặn (ví dụ lỗi máy in nếu vẫn có thể chụp và chia sẻ QR), dựa trên hành vi backend.
- Thống kê chỉ lấy từ API thật; nếu API chưa cung cấp, dùng thông tin hiện có hoặc đánh dấu chưa hỗ trợ, không hardcode số liệu.
- Hiển thị mã phiên, revision, lỗi worker, thông tin adapter và log cần cho operator; không đưa các chi tiết này ra màn hình khách.

### 7.2. Các trang quản trị

| Trang | Chức năng | Mức ưu tiên |
|---|---|---|
| Dashboard | Start/resume session, trạng thái, sự kiện | P0 |
| Event Settings | Tên/logo/banner, màu, chủ đề, text frame, quota, QR TTL | P0 |
| Session History | Danh sách, chi tiết, in lại, đối chiếu UNKNOWN theo quyền | P0 |
| Template Library | Import ZIP, draft, preview, activate, version | P0 |
| Filter Library | Import .cube, so sánh trước/sau, intensity, activate | P0 |
| System Health | Camera, printer, worker, Beauty, storage nếu API có | P0 |
| Device Settings | Cấu hình camera/máy in trong UI nếu có API tương ứng | P1 |
| User Management | UI quản lý tài khoản nếu được duyệt bổ sung | P2 |

- Giữ phân quyền admin/operator hiện có. Các menu ẩn theo quyền chỉ là hỗ trợ UI, backend vẫn phải kiểm tra quyền.
- Giữ cơ chế khóa Event Settings trong khi có phiên đang hoạt động.
- Dashboard có thể tái sử dụng API hiện có, chưa mở rộng API tổng hợp thống kê nếu không cần thiết.

## 8. Session state machine và điều hướng

Không thêm state hoặc đổi schema chỉ vì thay đổi giao diện.

| Backend state | Giao diện / hành vi |
|---|---|
| Không có active session | Welcome nếu Booth Run còn mở; nếu không thì Admin Dashboard |
| `NEW` | Booth Layout hoặc bước hợp lệ từ `ui_step` |
| `CAPTURING` | Booth Capture, khôi phục/đợi active job |
| `CAPTURED` | Booth Capture / Filter / Template theo `ui_step` và số slot |
| `RENDERING` | Booth Review với progress, chưa cho duyệt |
| `REVIEW` | Booth Review, chỉ duyệt khi preview hợp lệ |
| `FINALIZED` | Booth Print & QR |
| `CLOSED` / `CANCELLED` | Xóa state lượt cũ; trở về Welcome hoặc Admin nếu operator đã xác thực kết thúc Booth Run |

- Giữ `ui_step` 1–5 của backend nếu không cần migration. Review và Print & QR cùng bước backend 5, khác UI theo `REVIEW`/`FINALIZED`.
- Stepper kiosk 1–6 là chỉ số hiển thị; không gửi `ui_step=6` nếu backend chưa hỗ trợ.
- Backend là nguồn dữ liệu chính; reload hoặc restart phải truy vấn active session, trạng thái, revision và active job để khôi phục.
- Marker localStorage chỉ lưu ý định duy trì Booth Run. Không dùng localStorage hoặc URL thay cho quyền backend, trạng thái Photo Session hay tạo lượt.
- Không cho điều hướng sang bước styling khi chưa đủ ảnh; không đổi layout khi đã khóa; không in khi chưa finalize.
- Giữ CSRF, revision guard, idempotency key, job polling, retry và xử lý xung đột hiện có.

## 9. Cấu trúc source code mục tiêu

Ưu tiên tách dần các module từ `operator.js` và `operator.css`, giữ PHP + JavaScript ES Modules. Các file sau là đề xuất, cần đối chiếu routing, packaging, test và convention `AGENTS.md` trước khi tạo.

```text
custom/
├── public/
│   ├── index.php                 # Router/entry operator
│   ├── guest.php                 # Guest listener, giữ phạm vi quyền riêng
│   └── assets/
│       ├── css/
│       │   ├── tokens.css
│       │   ├── base.css
│       │   ├── components.css
│       │   ├── admin.css
│       │   └── booth.css         # Gồm style kiosk và download mobile scoped
│       └── js/
│           ├── shared/
│           │   ├── api-client.js
│           │   ├── auth.js
│           │   ├── notifications.js
│           │   └── dialogs.js
│           ├── admin/
│           │   ├── app.js
│           │   ├── dashboard.js
│           │   ├── events.js
│           │   ├── history.js
│           │   ├── templates.js
│           │   ├── filters.js
│           │   └── health.js
│           ├── booth/
│           │   ├── app.js
│           │   ├── session-store.js
│           │   ├── wizard.js
│           │   ├── layout.js
│           │   ├── capture.js
│           │   ├── filter.js
│           │   ├── template.js
│           │   ├── review.js
│           │   ├── delivery.js
│           │   └── download.js   # Chỉ nếu cần JS cho trang QR công khai
│           ├── browser-camera.js
│           └── dcc-camera.js
├── views/                       # PHP views nội bộ, ngoài public root nếu phù hợp
│   ├── admin/
│   └── booth/                   # Bao gồm view QR download/expired
├── src/                         # Tái sử dụng backend hiện tại
├── desktop/                     # Electron runtime
├── python/                      # Image pipeline
└── tests/
```

Guest download không import module auth, API operator, camera, print hoặc session-store. Có thể phục vụ CSS tối thiểu qua guest listener theo allowlist an toàn, hoặc dùng stylesheet được đóng gói trực tiếp tại view nếu listener không hỗ trợ static assets. Không mở toàn bộ `/assets` công khai chỉ để đồng bộ style.

## 10. Electron Kiosk Mode

- Kiểm tra `custom/desktop/main.mjs`, preload, setup, settings, supervisor và test packaging trước khi thay đổi.
- Admin chạy cửa sổ bình thường; khi mở/khôi phục Booth Run, kích hoạt kiosk fullscreen cho Booth và giữ qua mọi lượt chụp. Ưu tiên thay đổi trên cửa sổ hiện có để giảm phạm vi migration; nếu dùng cửa sổ riêng, phải kiểm soát lifecycle và quyền điều hướng.
- Chỉ bật fullscreen qua IPC đã được allowlist từ preload/main; không tắt context isolation hoặc bật Node integration để đơn giản hóa UI.
- Khi dùng trình duyệt thông thường, requestFullscreen cần thao tác người dùng; nếu không thành công, vẫn chuyển đúng Booth UI và cung cấp nút fullscreen phù hợp.
- Khóa lối thoát kiosk bằng cơ chế operator có xác thực; xác thực và phân quyền server là bắt buộc, không coi fullscreen là biện pháp bảo mật.
- Không tự động mở dashboard khi hết idle timeout. Chỉ khóa/hiện màn hình chờ an toàn khi phù hợp với trạng thái phiên.
- Khi app restart, kiểm tra active session và phục hồi đúng bước/job; nếu đang final, không gửi lại lệnh in chỉ vì reload.
- Giữ vận hành offline; kiểm tra QR trên điện thoại cùng LAN và khả năng truy cập guest listener thực tế.

## 11. Roadmap triển khai

Thực hiện theo từng phase, commit nhỏ, review/test trước khi chuyển phase. Mọi thay đổi cần theo quy định repository và duy trì khả năng rollback.

| Phase | Công việc | Deliverable / điều kiện hoàn thành |
|---|---|---|
| 0 — Baseline | Đọc AGENTS.md, kiểm tra routing, API, role, desktop, test hiện tại; lưu screenshot baseline | Inventory API/state, checklist chức năng, kết quả baseline test |
| 1 — UI Foundation | Design tokens, shared components, shell Admin/Booth, tách API client | Theme thống nhất, không thay đổi hành vi backend, CTA đạt touch target |
| 2 — Admin Start / Booth Entry | Dashboard tối thiểu, login, Start/Resume, routing, kiosk entry, safe return | Start thành công mới mở Booth; lỗi không chuyển trang; không tạo phiên trùng |
| 3 — Booth Capture | Layout, live view, countdown, slot list, retake | Đủ 4 layout, bảo toàn lock và reload recovery, 2 viewport mục tiêu |
| 4 — Booth Styling | Filter, Beauty preset, template, preview | Preview đúng LUT/frame, thông báo giới hạn Beauty, không sửa ảnh gốc |
| 5 — Review / Delivery / QR | Tách Review/Print & QR theo state, close, guest mobile | Duyệt đúng render, print guard/quota, QR tải đúng final, về Welcome; End Run có xác thực |
| 6 — Admin Management | Event, history, template/LUT, health | Các chức năng quản trị hiện có hoạt động và phân quyền đúng |
| 7 — Desktop & Regression | Kiosk fullscreen, recovery, hardware test, browser test, packaging | Hoàn tất test phần mềm và test Canon R10/CP1500 trên môi trường đích |

### 11.1. Thứ tự ưu tiên và ước lượng tham khảo

- P0: toàn bộ luồng Start Run → Welcome → Photo Session → Finalize → Print/QR → Close → Welcome → End Run, design system, tách hai UI, giữ chức năng quản trị hiện có và kiểm thử phân quyền.
- P1: phân loại filter nâng cao, số liệu dashboard mở rộng, cấu hình thiết bị từ UI nếu API hỗ trợ, auto-launch tùy chọn.
- P2: cải tiến phụ ngoài phạm vi chính, chỉ triển khai sau khi P0 ổn định.

Ước lượng sơ bộ cho một developer: khoảng 15–25 ngày công, phụ thuộc tình trạng baseline, khả năng tái sử dụng API, thời gian kiểm thử phần cứng và packaging. Đây là ước lượng lập kế hoạch, không phải cam kết tiến độ. Không tính thêm phát triển Beauty Preview hoặc backend quản lý thiết bị mới.

### 11.2. Migration và rollback

- Tạo nhánh riêng, ví dụ `feature/photobooth-kiosk-ui`.
- Không xóa ngay UI cũ; duy trì lối vào tương thích hoặc feature flag trong giai đoạn chuyển đổi nếu phù hợp với routing hiện tại.
- Giữ schema, endpoint và adapter hiện có để có thể rollback frontend mà không mất dữ liệu sự kiện/phiên.
- Không chạy song song hai frontend cùng điều khiển một camera/session nếu chưa có cơ chế kiểm soát. Khi chuyển UI cũ/mới, đóng hoặc khôi phục phiên một cách an toàn.
- Chỉ loại bỏ code cũ sau khi regression test, đóng gói và kiểm thử phần cứng đạt yêu cầu.

## 12. Kế hoạch kiểm thử và tiêu chí nghiệm thu

### 12.1. Chức năng và chuyển giao diện

- [ ] Đăng nhập xong vào Admin UI đúng role.
- [ ] Start Run mở Welcome mà không tạo Photo Session; khách nhấn Bắt đầu chụp mới tạo lượt; double-tap không tạo lượt thứ hai.
- [ ] Lỗi mở Run giữ Admin; lỗi tạo lượt giữ Welcome, có thể thử lại an toàn.
- [ ] Resume phiên đang hoạt động vào đúng bước, không tạo phiên mới.
- [ ] Chạy đầy đủ 4 layout và số slot tương ứng.
- [ ] Capture có Live View lớn, thumbnail chỉ đọc, một nút chụp; retake từ Review không mất ảnh còn lại, layout khóa đúng lúc.
- [ ] Chọn LUT/Beauty/template, quay lại chỉnh sửa trước finalize.
- [ ] Chỉ duyệt khi render/preview sẵn sàng; Review và Print & QR hiển thị theo state.
- [ ] In theo quota, xác nhận số bản, không gửi trùng khi bấm nhanh.
- [ ] UNKNOWN không được báo thành công hoặc tự in lại; đối chiếu theo quyền.
- [ ] QR tải đúng final asset; QR lỗi có retry riêng, không tạo bản final mới.
- [ ] Close thành công mới hoàn tất lượt, tự về Welcome; ít nhất 3 lượt liên tiếp có ID/ảnh/QR riêng và không xác thực giữa các lượt.
- [ ] End Run cần xác thực; mật khẩu sai không thoát kiosk; không tự hủy lượt hoặc in lại.

### 12.2. Giao diện touchscreen

- [ ] 1366×768 và 1920×1080: các CTA chính luôn nằm trong viewport, không tràn ngang.
- [ ] Chỉ vùng danh sách filter/template dài được cuộn; không cần cuộn toàn trang để bấm Tiếp tục.
- [ ] Touch target đủ lớn, không cần hover; thao tác chạm liên tục không gây lỗi trạng thái.
- [ ] Countdown dễ đọc từ khoảng cách chụp; live view không méo và crop guide đúng.
- [ ] Text tiếng Việt không bị lỗi font hoặc cắt chữ.
- [ ] Màu thương hiệu event vẫn bảo đảm tương phản; giảm chuyển động theo cấu hình accessibility.
- [ ] Trang download hoạt động ở 320, 375, 390, 430 CSS px; test iOS và Android thực tế.

### 12.3. Bảo mật và phục hồi

- [ ] Guest listener không truy cập được API admin/operator hoặc phiên khác.
- [ ] User role không đủ quyền không mở được trang hoặc API admin tương ứng.
- [ ] Không lộ dashboard quản trị khi khách thoát kiosk, dùng back hoặc truy cập URL trực tiếp trái quyền.
- [ ] QR hết hạn, bị thu hồi, token sai, rate limit có thông báo phù hợp.
- [ ] Reload tại từng bước, restart Electron và phục hồi active job đúng.
- [ ] Camera disconnect/timeout, worker lỗi, render/Beauty fallback xử lý có hướng dẫn và retry an toàn.
- [ ] Máy in mất kết nối, hết giấy hoặc UNKNOWN không tạo duplicate print job.
- [ ] Không có lỗi JavaScript console nghiêm trọng và không phụ thuộc Internet trong flow LAN/offline.

### 12.4. Regression và phần cứng

- [ ] Chạy bộ Playwright hiện có, cập nhật selector/test cho route và giao diện mới.
- [ ] Chạy các test PHP, Python và desktop liên quan tới phần thay đổi; dùng mock adapter cho CI khi không có phần cứng.
- [ ] Kiểm tra Canon EOS R10: adapter thực tế, live view, capture, retake, disconnect/reconnect, đóng kiosk.
- [ ] Kiểm tra Canon SELPHY CP1500: đúng khổ giấy, orientation, màu, số bản, queue, xử lý lỗi.
- [ ] So sánh preview render server và ảnh final/in: đúng crop, LUT, Beauty, frame và text event.
- [ ] Kiểm tra QR trên mạng LAN bằng điện thoại thật, kể cả trong môi trường không có Internet.
- [ ] Test bản Electron đóng gói trên hệ điều hành đích; không suy ra tương thích chỉ từ kết quả mock test.

## 13. Nguyên tắc dành cho AI/Codex khi triển khai

1. Đọc `AGENTS.md` và convention hiện tại trước khi sửa; không tự tạo hệ quy tắc mới.
2. Phân tích API, state, role và dependency của mỗi màn hình trước khi tách module.
3. Giữ nguyên hành vi backend đã được kiểm thử; mọi thay đổi API/schema phải có lý do và được xem xét riêng.
4. Không dùng dữ liệu demo/hardcode trong production; không log token, mật khẩu hoặc dữ liệu nhạy cảm.
5. Không bỏ guard, CSRF, revision, idempotency, quota, quyền in và giới hạn guest listener.
6. Ưu tiên UI tĩnh nhanh, tài nguyên local, preview có cache; đo hiệu năng thật thay vì suy đoán.
7. Mỗi phase phải có báo cáo file thay đổi, test đã chạy, kết quả, vấn đề còn lại và hướng rollback.
8. Không kết luận test phần cứng thành công nếu chỉ chạy mock adapter.
9. Nếu phát hiện xung đột giữa kế hoạch và source hiện tại, ưu tiên phân tích impact; báo cáo điểm cần điều chỉnh thay vì sửa rộng ngoài phạm vi.

## 14. Definition of Done

- Có đúng hai khu vực sản phẩm: Admin UI và Booth UI tích hợp trải nghiệm nhận ảnh QR.
- Operator bắt đầu/tiếp tục phiên tại Admin và chuyển sang kiosk đúng trạng thái.
- Booth hoàn thành sáu màn hình chụp và giao ảnh, tối ưu touchscreen ở hai độ phân giải mục tiêu.
- Guest Download đồng bộ branding với Booth nhưng giữ access boundary riêng theo token.
- Tất cả chức năng quản trị hiện có vẫn hoạt động đúng quyền.
- Không mất phiên khi reload/restart; không tạo trùng session/print job; không bypass bước duyệt.
- Test regression và test phần cứng mục tiêu đạt yêu cầu; tài liệu triển khai và rollback được cập nhật.

## 15. Quyết định và giới hạn cần xác nhận trong quá trình triển khai

- Gộp Booth/Guest về UX và design system, không gộp authentication hay listener công khai.
- Continuous Kiosk Mode là mặc định: Admin mở Booth Run, Welcome chờ khách tự bắt đầu lượt chụp; không có Photo Session cho đến khi khách nhấn Bắt đầu chụp.
- Close Photo Session quay về Welcome sau 3 giây. Chỉ End Run có xác thực mới thoát kiosk.
- Booth Run là marker cục bộ theo origin/profile, không có lịch sử run hoặc khóa liên máy ở backend. Nếu cần nhiều kiosk đồng thời hoặc thống kê run, đánh giá thiết kế persistence riêng.
- Theme mặc định tím mận/nền kem, giữ branding theo event và font local hiện có.
- Giữ backend state machine và `ui_step` hiện tại nếu có thể; bước hiển thị thứ 6 là trạng thái FINALIZED.
- Dashboard nâng cao và device/user management phụ thuộc API thực tế; không mặc định các endpoint mới đã tồn tại.
- Các đề xuất dựa trên lần đọc source trước; cần xác minh lại revision, quyền, route, API và phần cứng khi bắt đầu Phase 0.
