"use strict";

const { COLLECTIONS, col } = require("../config/db");

const DEFAULT_DEPARTMENTS = [
  { name: "Cardiology", slug: "cardiology", description: "Heart, blood vessels, and cardiovascular care.", icon: "heart" },
  { name: "Dermatology", slug: "dermatology", description: "Skin, hair, and nail conditions.", icon: "sparkles" },
  { name: "Pediatrics", slug: "pediatrics", description: "Medical care for infants, children, and adolescents.", icon: "baby" },
  { name: "Orthopedics", slug: "orthopedics", description: "Bones, joints, muscles, and mobility.", icon: "bone" },
  { name: "Neurology", slug: "neurology", description: "Brain, nerves, and nervous system care.", icon: "brain" },
  { name: "General Medicine", slug: "general-medicine", description: "Primary care, preventive checkups, and common illnesses.", icon: "stethoscope" },
  { name: "Gynecology", slug: "gynecology", description: "Women's reproductive and hormonal health.", icon: "flower" },
  { name: "Ophthalmology", slug: "ophthalmology", description: "Eye and vision care.", icon: "eye" },
  { name: "Psychiatry", slug: "psychiatry", description: "Mental health, emotional wellbeing, and behavioral care.", icon: "mind" },
  { name: "ENT", slug: "ent", description: "Ear, nose, and throat conditions.", icon: "ear" },
  { name: "Gastroenterology", slug: "gastroenterology", description: "Digestive system and liver care.", icon: "activity" },
  { name: "Endocrinology", slug: "endocrinology", description: "Hormones, diabetes, and metabolic health.", icon: "flask" },
];

async function ensureSeedData() {
  const departments = col(COLLECTIONS.DEPARTMENTS);
  if ((await departments.countDocuments()) === 0) {
    await departments.insertMany(
      DEFAULT_DEPARTMENTS.map((item) => ({ ...item, isActive: true, createdAt: new Date(), updatedAt: new Date() })),
      { ordered: false },
    ).catch(() => {});
  }
}

module.exports = { ensureSeedData, DEFAULT_DEPARTMENTS };
