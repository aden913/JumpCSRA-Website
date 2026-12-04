
import { type RouteConfig, index, route } from "@react-router/dev/routes";

export default [
  index("login.tsx"),
  route("home", "routes/home.tsx"),
  route("profile", "profile.tsx"),
  route("booking-contract", "routes/booking-contract.tsx"),
  route("checkout", "routes/checkout.tsx"),
  route("api/logistics", "routes/api.logistics.ts"),
  route("api/places/:operation", "routes/api.places.ts"),
  route("subscription-success", "routes/subscription-success.tsx"),
  route("sms-consent", "routes/sms-consent.tsx"),
  route("privacy-policy", "routes/privacy-policy.tsx"),
] satisfies RouteConfig;
