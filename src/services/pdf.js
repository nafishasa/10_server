"use strict";

// Load pdfkit's ESM entry lazily: pdfkit's CJS entry require()s fontkit (pure ESM),
// which fails on runtimes without require(esm) support. Using dynamic import() of
// pdfkit selects pdfkit.node.mjs, which imports fontkit natively via ESM.
let pdfDocumentPromise = null;
function getPdfDocument() {
  if (!pdfDocumentPromise) {
    pdfDocumentPromise = import("pdfkit").then((mod) => mod.default || mod);
  }
  return pdfDocumentPromise;
}

function formatBdt(amount) {
  return `৳${Number(amount || 0).toLocaleString("en-BD", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatDate(value) {
  if (!value) return "—";
  return new Date(value).toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

async function generateReceiptBuffer({ payment, appointment, doctor, patient }) {
  const PDFDocument = await getPdfDocument();
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 50 });
    const chunks = [];
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const teal = "#0F766E";
    const slate = "#334155";
    const muted = "#64748B";
    const line = "#E2E8F0";

    // Header band
    doc.rect(0, 0, 595, 108).fill(teal);
    doc.fillColor("#FFFFFF").font("Helvetica-Bold").fontSize(22).text("CareSync");
    doc.font("Helvetica").fontSize(10).fillColor("#CCFBF1").text("Telehealth & Specialist Care Booking");
    doc.font("Helvetica-Bold").fontSize(13).fillColor("#FFFFFF").text("PAYMENT RECEIPT", 380, 32, { align: "right", width: 165 });
    doc.font("Helvetica").fontSize(9).fillColor("#CCFBF1").text(payment.receiptNumber || payment.appointmentCode, 380, 52, { align: "right", width: 165 });

    let y = 140;
    doc.fillColor(slate).font("Helvetica-Bold").fontSize(11).text("Receipt Details", 50, y);
    y += 22;

    const row = (label, value) => {
      doc.fillColor(muted).font("Helvetica").fontSize(9.5).text(label, 50, y, { width: 165 });
      doc.fillColor(slate).font("Helvetica-Bold").fontSize(10).text(String(value || "—"), 215, y, { width: 330 });
      y += 20;
    };

    row("Appointment Reference", appointment.appointmentCode);
    row("Transaction Reference", payment.stripePaymentIntentId || payment.stripeSessionId || "—");
    row("Receipt Number", payment.receiptNumber || "—");
    row("Issue Date", formatDate(payment.paidAt || new Date()));
    row("Verified Payment Status", "PAID (Verified via Stripe)");
    row("Consultation Mode", appointment.mode === "in-person" ? "In-Person" : "Online");

    y += 12;
    doc.moveTo(50, y).lineTo(545, y).strokeColor(line).lineWidth(1).stroke();
    y += 20;

    doc.fillColor(slate).font("Helvetica-Bold").fontSize(11).text("Patient", 50, y);
    doc.fillColor(slate).font("Helvetica-Bold").fontSize(11).text("Specialist", 320, y);
    y += 20;
    doc.fillColor(muted).font("Helvetica").fontSize(9.5).text(patient?.name || appointment.patientName || "—", 50, y, { width: 250 });
    doc.fillColor(muted).font("Helvetica").fontSize(9.5).text(doctor?.name || appointment.doctorName || "—", 320, y, { width: 225 });
    y += 16;
    doc.text(patient?.email || appointment.patientEmail || "—", 50, y, { width: 250 });
    doc.text(doctor?.specialty || appointment.departmentName || "—", 320, y, { width: 225 });
    y += 16;
    if (doctor?.medicalRegistrationNumber) {
      doc.text(`Reg. No: ${doctor.medicalRegistrationNumber}`, 320, y, { width: 225 });
    }

    y += 38;
    doc.moveTo(50, y).lineTo(545, y).strokeColor(line).stroke();
    y += 20;
    doc.fillColor(slate).font("Helvetica-Bold").fontSize(11).text("Appointment", 50, y);
    y += 20;
    row("Date", appointment.date);
    row("Time", `${appointment.startTime} – ${appointment.endTime}`);
    row("Department", appointment.departmentName);
    row("Specialist Registration", doctor?.medicalRegistrationNumber || "Not provided");

    y += 12;
    doc.moveTo(50, y).lineTo(545, y).strokeColor(line).stroke();
    y += 20;
    doc.fillColor(slate).font("Helvetica-Bold").fontSize(11).text("Fee Breakdown", 50, y);
    y += 24;
    doc.fillColor(muted).font("Helvetica").fontSize(10).text("Consultation Fee", 50, y);
    doc.fillColor(slate).font("Helvetica-Bold").fontSize(10).text(formatBdt(appointment.feeBdt), 400, y, { align: "right", width: 145 });
    y += 18;
    doc.text("Service / Platform Fee", 50, y);
    doc.text(formatBdt(0), 400, y, { align: "right", width: 145 });
    y += 14;
    doc.moveTo(50, y).lineTo(545, y).strokeColor(line).stroke();
    y += 18;
    doc.fillColor(teal).font("Helvetica-Bold").fontSize(12).text("Total Paid", 50, y);
    doc.text(formatBdt(payment.amount), 400, y, { align: "right", width: 145 });

    y += 60;
    doc.rect(50, y, 495, 40).fill("#F0FDFA");
    doc.fillColor(teal).font("Helvetica-Bold").fontSize(9).text("VERIFIED PAYMENT", 62, y + 8);
    doc.fillColor(slate).font("Helvetica").fontSize(8.5).text(
      "This receipt reflects a payment verified by Stripe. CareSync does not store card details. For billing questions, contact support@caresync.example.",
      62,
      y + 21,
      { width: 470 },
    );

    doc.fillColor(muted).font("Helvetica").fontSize(8).text(
      "CareSync — General health platform. Consultations do not replace emergency medical services.",
      50,
      780,
      { align: "center", width: 495 },
    );

    doc.end();
  });
}

module.exports = { generateReceiptBuffer };
