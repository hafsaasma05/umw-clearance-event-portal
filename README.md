# UMW Academic Clearance & Society Event Management Dynamic Web Portal

A unified web portal built for **University of Mianwali (UMW)** students, administrators, and event organizers to streamline **Academic Clearance & Dues Tracking** alongside **Society Event Passes & QR Attendance** in a single web application.

## Course & Developer Information
* **Course:** Web Technology
* **Instructor:** Mr. Shahzeb Iqbal
* **Institution:** University of Mianwali (UMW)
* **Developer:** Hafsa

## Key Features
* **Authentication & Role Access:** Secure user registration and login using `bcrypt` password hashing and JSON Web Tokens (`JWT`).
* **Academic Clearance & Dues Tracking:**
  * Department-wise clearance tracking and dues status management.
  * Payment receipt submission and administrative verification.
  * Automatic final clearance status (`COMPLETED`) once required clearances are approved.
* **Society Event Passes & QR Attendance:**
  * Event creation and management for society events.
  * Unique event pass generation with QR code support.
  * Attendance verification and marking (`PRESENT`).

## Tech Stack
* **Frontend:** HTML5, CSS3, JavaScript
* **Backend:** Node.js, Express.js, JWT, bcrypt
* **Database:** MySQL (`umw_portal_db`)
* **Version Control:** Git & GitHub

## Database Schema (`umw_portal_db`)
The database uses five related tables:
1. `users`
2. `departments`
3. `clearance_records`
4. `events`
5. `event_passes`

## Project Structure
```text
UMW -Portal/
├── backend/
│   ├── server.js
│   ├── package.json
│   ├── package-lock.json
│   └── .env
├── frontend/
│   └── index.html
├── .gitignore
└── README.md