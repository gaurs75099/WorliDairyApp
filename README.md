# Worli Dairy — Daily Milk Subscription & Morning Delivery Platform

A full-stack, single-source-of-truth platform for a Bengaluru daily milk & dairy subscription business serving **Consumers**, **Riders**, and **Operations Admins** across one shared backend.

---

## 1. Demo Logins (Test Accounts Only)

Fixed mock OTP for all phone logins: **`123456`**

| Role | Account State | Login (phone or email) | Password or OTP |
| :--- | :--- | :--- | :--- |
| **Consumer** | Active subscription, ₹850 wallet balance, 6-day running streak, 7 days of history | `9876543210` | `123456` |
| **Consumer** | New account with no subscription (eligible for ₹1 milk offer) | `9876543211` | `123456` |
| **Rider** | Has Zone A route assigned for today (Ramesh Gowda) | `9876543220` | `123456` |
| **Admin** | Full access (Operations Web Portal) | `admin@worlidairy.in` | `admin123` |

*(Additional seeded Rider 2: `9876543221` / OTP `123456`)*

---

## 2. Architecture Overview

```text
+---------------------------+      +---------------------------+
|   Mobile App (Expo RN)    |      |  Admin Portal (React/Vite)|
|  - Consumer Mode (Light)  |      |  - Live Route Telemetry   |
|  - Rider Mode (Dark/Offline)     |  - Demand Sheet & CSV     |
+-------------+-------------+      +-------------+-------------+
              |                                  |
              +----------------+-----------------+
                               | REST / JSON (JWT + IST)
                               v
              +----------------------------------+
              |   Node.js + Express + TypeScript |
              |   - IST Time Engine (UTC+05:30)  |
              |   - Single-Source Scheduler      |
              |   - Idempotent Wallet & Sync     |
              |   - Server Offers & Razorpay HMAC|
              +----------------+-----------------+
                               |
                               v
              +----------------------------------+
              |     SQLite / Prisma ORM          |
              |  (Portable schema -> PostgreSQL) |
              +----------------------------------+
```

### Single Source of Truth
- All delivery projections (`Delivery` + `DeliveryItem` rows) are materialized and re-synced on the server whenever a consumer creates/edits a subscription, skips tomorrow, pauses for vacation, or adds a one-time item.
- When a consumer skips tomorrow before **8:00 PM IST**, `syncCustomerDeliveryForDate` transitions that `Delivery` to `SKIPPED` and clears its items. The stop immediately drops off the **Rider's route** and its units leave the **Admin's procurement demand sheet**.
- All money is stored as integer **paise** (`Int`). Wallet deductions, Razorpay verifications, webhooks, and offline rider sync actions require unique `idempotencyKey`s inside atomic `prisma.$transaction` blocks so no duplicate charge or double credit can ever happen.

---

## 3. Setup & Running Locally

### Prerequisites
- Node.js 20+ and npm

### A. Backend API (`backend/`)
```bash
cd backend
cp .env.example .env
npm install
npx prisma generate
npx prisma db push
npm run db:seed
npm run dev          # Starts on http://localhost:4000
```
Run automated tests (IST cutoff, rider lockout, wallet & Razorpay HMAC, offers/streaks, single source of truth):
```bash
npm test
```

### B. Admin Web Portal (`admin-web/`)
```bash
cd admin-web
cp .env.example .env
npm install
npm run dev          # Starts on http://localhost:5173
```

### C. Mobile App — Consumer + Rider (`mobile/`)
```bash
cd mobile
npm install
npx expo start       # Scan with Expo Go, or press 'w' for Web / 'a' for Android Emulator
```
- **API URL**: Defaults to `http://10.0.2.2:4000/api` on Android Emulator and `http://localhost:4000/api` on Web. You can also change the backend URL directly inside the Login screen under *"Configure Backend Server URL"*.
- **Razorpay Test Mode**: Add your Razorpay test keys (`RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET`) in `backend/.env`. When keys are present, the app launches real Razorpay Test Checkout (`checkout.razorpay.com`) and verifies the HMAC-SHA256 signature on the backend; without keys, it runs an interactive Razorpay Test Mode sheet using the same server verification flow.

---

## 4. Assumptions, Scope Decisions & AI Tools

- **Vacation Pause & Streak**: A planned vacation pause **freezes (preserves)** the consumer's delivery streak rather than resetting it to zero, because pausing in advance avoids dairy wastage and isn't a payment failure. Unpaid deliveries due to insufficient wallet balance break the streak.
- **IST Timezone**: All dates, order cutoffs (`20:00` IST), and rider lockouts (`07:00` IST) are computed explicitly in `UTC+05:30` inside `backend/src/utils/istTime.ts`, completely independent of device or server timezone.
- **Admin Testing Flexibility**: Cutoff and lockout times are configurable in Admin Settings so reviewers can test live rider deliveries outside the 5:00–7:00 AM IST window without altering server code.
- **Scope Cut on Purpose**: Cut real SMS OTP gateway (fixed mock OTP `123456`), push notification delivery (in-app status/calendar updates instead), and cash-on-delivery collection (prepaid wallet only) to keep the core subscription, offline sync, and payment invariants rock-solid.
- **AI Tools Disclosure**: Used AI coding assistance (Gemini / Antigravity) to scaffold boilerplate Express routes, Prisma schema, React/React Native UI components, and Vitest test cases; all business logic, IST cutoff/lockout edge cases, idempotency invariants, and test assertions were reviewed and verified.

---

## 5. Business Questions

### 1. A customer taps "skip tomorrow" at 8:05 PM, 5 minutes after cutoff. What should the app do, and why?
The app must reject modifying tomorrow's delivery and clearly explain: *"Nightly cutoff (8:00 PM IST) has passed; changes now apply from the day after tomorrow"*, pre-selecting that date instead. By 8:05 PM, procurement quantities are already locked with dairy farms, chilling plants, and morning route packers. Allowing last-minute skips creates immediate unsold inventory of highly perishable milk and breaks morning route manifests. Enforcing the cutoff strictly on the server (in IST, never trusting device clocks) protects dairy unit economics while still giving the customer a one-tap way to skip the day after tomorrow.

### 2. A rider marks a stop Not delivered. What should happen to the customer's wallet, the unsold milk, and the customer's notifications?
- **Customer's wallet**: Do **not** charge the customer (`charged = false`). Prepaid trust depends on paying only for successfully fulfilled deliveries.
- **Unsold milk**: Log the undelivered units against the rider's return manifest so the hub reconciles leftover pouches at shift end—usable for same-day local counter/curd conversion before spoilage, while feeding into route failure analytics.
- **Customer's notifications**: Immediately notify the customer with the exact reason (*customer unavailable*, *gate locked*, or *address not found*) and prompt them to update delivery instructions (e.g., *"hang bag on gate"*) so tomorrow's delivery succeeds.

### 3. A rider marks a stop Delivered while offline at 6:55 AM, and the phone syncs at 7:20 AM, after the lockout. How does your system decide whether to accept it, without trusting the phone's clock blindly?
In our implementation, the server enforces the **7:00 AM IST** lockout strictly against server IST time (`REJECTED_LOCKOUT`), closing open stops as `"missed delivery window"` without charging the customer—because a client clock can be forged (e.g., setting the phone back to 6:55 AM). In production, to support genuine offline drops before 7:00 AM without trusting the phone clock blindly, I would require a **server-signed shift nonce** issued at 5:00 AM plus **cryptographic proof**: GPS coordinates inside the stop's geofence, a photo EXIF/hash, and a short **grace window** (e.g., until 7:15 AM) where offline actions from an uninterrupted route sequence are accepted if the next stop wasn't spoofed—otherwise flagged for Admin review before wallet debit.

### 4. Beyond adding up subscriptions, how would you estimate tomorrow's demand more accurately? Think about new sign-ups, vacations and festivals.
Start from committed base demand (active subscriptions minus scheduled skips/vacation pauses plus confirmed one-time add-ons), then apply three adjustments:
1. **New sign-ups & churn buffer**: Add a rolling 7-day average of late afternoon/pre-cutoff sign-ups and expected wallet-insufficient drop-offs (customers with `< 1 day` balance who haven't recharged by 6 PM).
2. **Festival & weekday seasonality**: Apply historical multipliers for Indian festivals (e.g., paneer/ghee/curd spikes during Diwali, Navratri, Ugadi, or weekends) and dips during long-weekend school holidays when urban Bengaluru travel rises.
3. **Safety buffer by SKU shelf life**: Keep a small hub buffer only on longer-life SKUs (curd/paneer/ghee) and near-zero buffer on fresh pouches.

### 5. Milk spoils within hours. Which feature in your app does most to reduce wastage?
The **8:00 PM IST nightly order cutoff combined with the Single-Source-of-Truth Demand Sheet**. Because skips, vacation pauses, quantity changes, and one-time add-ons lock at 8:00 PM and immediately feed the Admin procurement/packing sheet, the dairy procures and packs *exact* committed demand before midnight rather than guessing based on static subscriber counts. Secondary features like low-balance warnings (< 2 days) also prevent morning delivery failures caused by empty wallets.

### 6. Which single metric would you put at the top of the admin home screen, and why?
**On-Time Morning Fulfillment Rate (`Delivered Stops / Active Scheduled Stops before 7:00 AM IST`)**. In a daily essentials business, retention lives or dies by whether milk is at the customer's door when they wake up. Revenue follows automatically if fulfillment stays above 98–99%, whereas a drop in fulfillment immediately exposes route bottlenecks, rider shortages, locked-gate instructions issues, or stockouts while there is still time to intervene and issue proactive refunds.

### 7. Which offer or game mechanic in your app will do most to keep customers subscribed, and how do you stop people abusing it, for example by creating many new accounts?
The **Delivery Streak with Milestone Rewards** (7-day wallet credit, 30-day free curd add-on, 90-day bonus) drives long-term retention far better than one-time acquisition discounts because customers avoid breaking an active streak and keep their wallet topped up. To stop multi-account abuse of the ₹1 new-subscriber offer (`MILK1`):
1. Enforce `OfferRedemption` limits strictly on the server.
2. Deduplicate **delivery address + normalized street/flat + GPS coordinates** and **device fingerprint / Razorpay UPI VPA / card hash**, so a customer creating a second phone number for the same flat is blocked from new-subscriber offers.

### 8. What did you cut, and what would you build next with one more week?
**Cut intentionally**: Real SMS OTP gateway (used fixed mock OTP `123456`), push notifications (FCM/APNs), cash-on-delivery ledger, and live rider map tracking—prioritizing rock-solid IST cutoffs, single-source-of-truth sync, idempotent wallet/Razorpay verification, and offline rider queuing.

**With one more week, I would build**:
1. **FCM/WhatsApp morning notifications** when a stop is marked Delivered (with proof photo) or Not Delivered.
2. **Address/UPI-VPA deduplication** on new-subscriber offers.
3. **Automated low-balance reminder cron** at 6:00 PM IST (2 hours before the 8:00 PM cutoff) with a 1-tap UPI recharge link.
4. **PostgreSQL + S3/Cloudinary** media storage for production hosting.
