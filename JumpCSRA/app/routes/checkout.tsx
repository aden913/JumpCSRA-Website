import React, { useState, useEffect, useRef, useCallback } from "react";
import { flushSync } from "react-dom";
import { data, useLoaderData, useNavigate, useSearchParams } from "react-router";
import { bookingContractRequest } from "../utils/bookingContract.server";
import { LocalStorageDebugger } from "../components/LocalStorageDebugger";
import { RouterNav } from "../components/RouterNav";
import { SearchBar } from "../components/SearchBar";
import { GooglePlacesAutocomplete } from "../components/GooglePlacesAutocomplete";
import { MobileBottomMenu } from "../components/MobileBottomMenu";
import { ProfileMenuSidebar } from "../components/ProfileMenuSidebar";
import MembershipCheckout from "../components/MembershipCheckout";
import ContractSigning from "../components/ContractSigning";
import { onAuthStateChanged } from "firebase/auth";
import { auth, firestore, functions } from "../components/FirebaseConfig";
import { httpsCallable } from "firebase/functions";
import { doc, setDoc, getDoc, updateDoc, arrayUnion } from "firebase/firestore";
import { getDatabase, ref, push, set, get } from "firebase/database";
import type { User as FirebaseUser } from "firebase/auth";
import type { CartItem } from "../components/CartSidebar";
import { useInflateables } from "../hooks/useInflateables";
import { useCartSettings } from "../hooks/useCartSettings";
import { useCategories } from "../hooks/useCategories";
import { useDeliveryAddressVerification } from "../hooks/useDeliveryAddressVerification";
import { generateUniqueGiftCardCode, createGiftCardInDatabase, useDiscounts, validateGiftCard } from "../hooks/useDiscounts";
import { scheduleDepositReminderEmail, scheduleEventConfirmationEmail, schedulePostEventThanksEmail, scheduleRebookingReminderEmail, sendBookingConfirmationEmail, sendGiftCardEmail } from "../utils/backendEmailService";
import { notifications } from '@mantine/notifications';
import { Notifications } from '@mantine/notifications';
import { MantineProvider } from '@mantine/core';
import { PayPalScriptProvider, PayPalButtons } from "@paypal/react-paypal-js";
import { 
  saveBookingData, 
  loadBookingData, 
  saveContractData, 
  loadContractData,
  loadContractByOrderID,
  updateBookingStatus,
  updateContractStatus,
  generateOrderID,
  generateContractID,
  isBookingWithinTwoDays,
  determineInitialBookingStatus,
  updateBookingStatusBasedOnPayment,
  getIncompleteBookingsForUser,
  shouldDeferBooking,
  deferBooking,
  getUserWallet,
  addWalletTransaction,
  deletePendingBookingsWithOverlappingItems,
  getUserPaymentInfo,
  addSavedPaymentMethod
} from "../utils/databaseUtils";
import type { BookingData, ContractData, UserWallet } from "../utils/databaseUtils";

// Define ContractMetadata type for legacy bookings
interface ContractMetadata {
  contractId: string;
  orderId?: string;
  userId: string;
  customerName?: string;
  customerEmail?: string;
  customerPhone?: string;
  customerAddress?: string;
  eventDate?: string;
  eventEndDate?: string;
  deliveryDate?: string;
  deliveryTime?: string;
  deliveryAddress?: string;
  contractStatus?: 'pending' | 'signed' | 'completed';
  status?: 'deferred' | 'pending' | 'deposited' | 'confirmed' | 'completed' | 'cancelled';
  deposit?: number;
  customerInfo?: {
    firstName?: string;
    lastName?: string;
    name?: string;
    email?: string;
  };
  contractDate?: string;
  createdAt?: string;
  agreementSections?: any[];
  signature?: {
    signatureData: string;
    signedAt: string;
    signatureMethod: string;
  };
  initials?: string;
  orderDetails?: any;
}
import { checkItemAvailability, isPartyEssentialProduct } from "../utils/availabilityUtils";
import '@mantine/notifications/styles.css';
import '../styles/notifications-center.css';
import '../styles/checkout-buttons.css';
import '../styles/checkout.css';

export function meta() {
  return [
    { title: "Checkout - Jump CSRA Party Rental" },
    { name: "description", content: "Complete your party rental order" },
  ];
}

export async function loader({ request }: { request: Request }) {
  const params = new URL(request.url).searchParams;
  const invite = params.get('paymentInvite');
  if (!invite) return { paymentBooking: null, paymentLinkInvalid: false };
  const result = await bookingContractRequest({ action: 'open', invite });
  const paymentBooking = result.body.checkout && result.body.bookingId === params.get('booking')
    ? result.body.bookingId as string : null;
  return data({ paymentBooking, paymentLinkInvalid: !paymentBooking }, {
    headers: { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
  });
}

export function headers({ loaderHeaders }: { loaderHeaders: Headers }) {
  return loaderHeaders;
}

export default function Checkout() {
  const { paymentBooking, paymentLinkInvalid } = useLoaderData<typeof loader>();
  if (paymentLinkInvalid) {
    return <main className="contract-container"><h1>Payment link unavailable</h1><p>Open your original booking link to check its status.</p></main>;
  }
  return <CheckoutForm paymentBooking={paymentBooking} />;
}

function CheckoutForm({ paymentBooking }: { paymentBooking: string | null }) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [user, setUser] = useState<FirebaseUser | null>(null);
  const [userProfile, setUserProfile] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [giftCardValueInputs, setGiftCardValueInputs] = useState<{[idx: number]: string}>({});
  const inflateables = useInflateables();
  const categories = useCategories(inflateables);
  
  // Check if this is a membership checkout
  const isMembershipCheckout = searchParams.get('membership') === 'jump-club';
  
  // Cart sidebar options - use persistent cart settings
  const cartSettings = useCartSettings();
  
  const [calendarDateRange, setCalendarDateRange] = useState<[Date | null, Date | null]>([null, null]);
  const [latePickup, setLatePickup] = useState<string>(''); // For optional late pickup time (6pm/7pm/8pm)

  // Helper function to get product image from inflateables data
  const getProductImage = (productName: string): string => {
    if (!productName) {
      console.warn('getProductImage: No product name provided');
      return 'https://storage.googleapis.com/pppro-b060e.firebasestorage.app/inflateables/default.webp';
    }
    
    const product = inflateables.find(item => 
      item.name && item.name.toLowerCase() === productName.toLowerCase()
    );
    
    if (!product) {
      console.warn(`getProductImage: Product "${productName}" not found in inflateables data`);
      return 'https://storage.googleapis.com/pppro-b060e.firebasestorage.app/inflateables/default.webp';
    }
    
    if (!product.img) {
      console.warn(`getProductImage: Product "${productName}" has no image path`);
      return 'https://storage.googleapis.com/pppro-b060e.firebasestorage.app/inflateables/default.webp';
    }
    
    return product.img;
  };

  // Function to remove item from cart
  const removeItemFromCart = (indexToRemove: number) => {
    const updatedCart = cart.filter((_, index) => index !== indexToRemove);
    setCart(updatedCart);
    
    // Update localStorage
    if (updatedCart.length === 0) {
      localStorage.removeItem('cart');
    } else {
      localStorage.setItem('cart', JSON.stringify(updatedCart));
    }
  };

  const getAvailableQuantityForCartItem = (item: CartItem, cartIndex: number) => {
    const available = itemAvailability.get(item.name);
    if (available === undefined) return 0;
    const otherCartQuantity = cart.reduce((sum, entry, index) =>
      entry.name === item.name && index !== cartIndex ? sum + (entry.quantity ?? 1) : sum, 0);
    const otherAdditions = cartIndex < cart.length ? (lastMinuteAdditions[item.name] ?? 0) : 0;
    return Math.max(0, available - otherCartQuantity - otherAdditions);
  };

  // Function to update cart item quantity
  const updateCartItemQuantity = (cartIndex: number, newQuantity: number) => {
    const item = cart[cartIndex];
    // Debug log removed
    
    if (!item || !isPartyEssentialProduct(item)) {
      // Item not found or not party essential, skipping
      return;
    }

    const maxAvailable = getAvailableQuantityForCartItem(item, cartIndex);
    // Debug log removed
    
    if (!Number.isSafeInteger(newQuantity) || newQuantity < 1 || newQuantity > maxAvailable) {
      // Fail silently for delivery-related availability issues
      return;
    }

    const updatedCart = [...cart];
    updatedCart[cartIndex] = { ...item, quantity: newQuantity };
    // Setting updated cart
    setCart(updatedCart);
    
    // Update localStorage
    localStorage.setItem('cart', JSON.stringify(updatedCart));
    
    // Delivery-related notifications removed - fail silently
  };

  // Checkout-specific state
  const {
    deliveryAddress,
    setDeliveryAddress,
    deliveryCost,
    setDeliveryCost,
    addressConfirmed,
    setAddressConfirmed,
    calculatingDistance,
    setCalculatingDistance,
    addressInputRef,
    handleAddressChange,
    handlePlaceSelected,
    confirmAddress,
  } = useDeliveryAddressVerification();
  const [deliverySkipped, setDeliverySkipped] = useState<boolean>(false); // Track if delivery was skipped for dev
  const [contractSigned, setContractSigned] = useState<boolean>(false);
  const [contractValidData, setContractValidData] = useState<any>(null);
  const [isContractValid, setIsContractValid] = useState<boolean>(false);
  const [showContract, setShowContract] = useState<boolean>(false);
  
  // Payment state
  const [paymentCompleted, setPaymentCompleted] = useState<boolean>(false);
  const [paymentId, setPaymentId] = useState<string>("");
  const [processingPayment, setProcessingPayment] = useState<boolean>(false);
  const [authorizationHoldRequired, setAuthorizationHoldRequired] = useState<boolean>(false);
  const [authorizationHoldCompleted, setAuthorizationHoldCompleted] = useState<boolean>(false);
  const [processingAuthorizationHold, setProcessingAuthorizationHold] = useState<boolean>(false);
  const [authorizationHoldError, setAuthorizationHoldError] = useState<string | null>(null);
  const [pendingBookingId, setPendingBookingId] = useState<string>("");
  const [requiresPhoneCall, setRequiresPhoneCall] = useState<boolean>(false);
  const [loadingBookingFromUrl, setLoadingBookingFromUrl] = useState<boolean>(false);
  const [bookingLoadedFromUrl, setBookingLoadedFromUrl] = useState<boolean>(false);
  const [paymentType, setPaymentType] = useState<'full' | 'deposit'>('full');
  const [actualAmountPaid, setActualAmountPaid] = useState<number | null>(null);
  const [originalBookingTotal, setOriginalBookingTotal] = useState<number | null>(null);
  const [isDeferredBooking, setIsDeferredBooking] = useState<boolean>(false);
  const [tipAmount, setTipAmount] = useState<number>(0);
  const [eventNotes, setEventNotes] = useState<string>('');
  
  // Promo code state
  const [promoCode, setPromoCode] = useState<string>("");
  const [appliedPromoCode, setAppliedPromoCode] = useState<any>(null);
  const [promoCodeError, setPromoCodeError] = useState<string | null>(null);
  const [checkingPromoCode, setCheckingPromoCode] = useState<boolean>(false);
  
  // Store completed order data for display after cart is cleared
  const [completedOrderCart, setCompletedOrderCart] = useState<CartItem[]>([]);
  
  // Profile menu sidebar state
  const [isProfileMenuOpen, setIsProfileMenuOpen] = useState(false);

  // Wallet State
  const [userWallet, setUserWallet] = useState<UserWallet | null>(null);
  const [useWalletFirst, setUseWalletFirst] = useState<boolean>(false);
  const [walletAppliedAmount, setWalletAppliedAmount] = useState<number>(0);
  
  // Checkout step management - dynamically determine starting step
  type CheckoutStep = 'cart-delivery' | 'party-essentials' | 'contract' | 'payment';
  
  const [currentStep, setCurrentStep] = useState<CheckoutStep>('cart-delivery');
  
  const [visitedSteps, setVisitedSteps] = useState<Set<CheckoutStep>>(() => new Set(['cart-delivery']));

  // Debug: Log cart changes
  useEffect(() => {
    console.log('🔍 [CART CHANGE] Cart state updated');
    console.log('  - cart.length:', cart.length);
    console.log('  - cart:', JSON.stringify(cart.map(item => ({
      name: item.name,
      isGiftCard: item.isGiftCard,
      isMembership: item.isMembership,
      category: item.category
    })), null, 2));
  }, [cart]);

  // Debug: Log step changes
  useEffect(() => {
    console.log('🔍 [STEP CHANGE] Current step updated:', currentStep);
    console.log('  - visitedSteps:', Array.from(visitedSteps));
  }, [currentStep, visitedSteps]);

  // Update step when cart loads or changes - handle gift card vs rental flow
  useEffect(() => {
    console.log('🔍 [CHECKOUT STEP DEBUG] useEffect triggered');
    console.log('  - loading:', loading);
    console.log('  - user:', user ? user.email : 'null');
    console.log('  - cart.length:', cart.length);
    console.log('  - cart items:', cart.map(item => ({
      name: item.name,
      isGiftCard: item.isGiftCard,
      isMembership: item.isMembership,
      category: item.category
    })));
    
    if (!loading && user && cart.length > 0) {
      // Check if current cart has only gift cards/memberships
      const onlyGiftCards = cart.every(item => item.isGiftCard || item.isMembership);
      const hasInflateables = cart.some(item => !item.isGiftCard && !item.isMembership);
      
      console.log('  - onlyGiftCards:', onlyGiftCards);
      console.log('  - hasInflateables:', hasInflateables);
      console.log('  - currentStep:', currentStep);
      console.log('  - visitedSteps:', Array.from(visitedSteps));
      
      // Only switch steps if user is still on the initial step
      const isOnInitialStep = currentStep === 'cart-delivery' || (visitedSteps.size === 1 && visitedSteps.has('cart-delivery'));
      console.log('  - isOnInitialStep:', isOnInitialStep);
      
      if (isOnInitialStep) {
        if (onlyGiftCards) {
          // Gift cards only: switch to payment
          console.log('  ✅ SWITCHING TO PAYMENT STEP for gift cards');
          setCurrentStep('payment');
          setVisitedSteps(new Set(['payment']));
        } else if (hasInflateables && currentStep === 'payment') {
          // Rental items added: switch back to cart-delivery
          console.log('  ✅ SWITCHING TO CART-DELIVERY for rental items');
          setCurrentStep('cart-delivery');
          setVisitedSteps(new Set(['cart-delivery']));
        } else {
          console.log('  ⏸️ No step switch needed');
        }
      } else {
        console.log('  ⏸️ Not on initial step, skipping switch');
      }
    } else {
      console.log('  ⏸️ Conditions not met for step switch');
    }
  }, [loading, user, cart, cart.length]); // React to cart changes
  
  // Last-minute additions state
  const [lastMinuteAdditions, setLastMinuteAdditions] = useState<{[key: string]: number}>({});
  const [showQuantityModal, setShowQuantityModal] = useState<string | null>(null);
  const [selectedQuantity, setSelectedQuantity] = useState<number>(1);
  
  // Party essentials carousel navigation state
  const [carouselScrollPosition, setCarouselScrollPosition] = useState<number>(0);
  const carouselRef = useRef<HTMLDivElement>(null);
  
  // Start with the saved event dates and refine the stock check when a duration is chosen.
  const availabilityStart = calendarDateRange[0];
  const availabilityEnd = calendarDateRange[1] ?? availabilityStart;
  const rentalDuration = cartSettings.duration;
  const [availabilityResult, setAvailabilityResult] = useState<{
    start: Date;
    end: Date;
    duration: string;
    counts: Map<string, number>;
  } | null>(null);
  const itemAvailability = availabilityResult?.start === availabilityStart &&
    availabilityResult.end === availabilityEnd && availabilityResult.duration === rentalDuration
      ? availabilityResult.counts
      : new Map<string, number>();
  const [loadingAvailability, setLoadingAvailability] = useState(false);
  const [availabilityFailed, setAvailabilityFailed] = useState(false);
  const [availabilityAttempt, setAvailabilityAttempt] = useState(0);
  const [availableDurations, setAvailableDurations] = useState<Set<string>>(new Set(['4hours', '24hours', '48hours']));
  
  // Email state for promotional gift cards
  const [promotionalGiftCardEmail, setPromotionalGiftCardEmail] = useState<string>("");
  const [promotionalEmailConfirmed, setPromotionalEmailConfirmed] = useState<boolean>(false);
  
  // Gift card redemption state
  const [giftCardCode, setGiftCardCode] = useState<string>("");
  const [appliedGiftCard, setAppliedGiftCard] = useState<{code: string; balance: number; appliedAmount: number} | null>(null);
  const [giftCardError, setGiftCardError] = useState<string | null>(null);
  const [validatingGiftCard, setValidatingGiftCard] = useState<boolean>(false);
  
  // Track generated gift card codes for display on success screen
  const [generatedGiftCards, setGeneratedGiftCards] = useState<Array<{
    code: string;
    value: number;
    isPromotional: boolean;
  }>>([]);
  
  // Pricing rates state
  interface PricingRate {
    id: string;
    name: string;
    type: 'number' | 'percent';
    amount: number;
    active: boolean;
    startDate: string;
    endDate: string;
  }
  
  const [dashboardRates, setDashboardRates] = useState<PricingRate[]>([]);
  const [appliedRates, setAppliedRates] = useState<Array<{ name: string; adjustment: number }>>([]);
  const [loadingRates, setLoadingRates] = useState<boolean>(false);
  
  // Contract state variables
  const [customerInitials, setCustomerInitials] = useState<string>("");
  const [typedSignature, setTypedSignature] = useState<string>("");
  const [contractSections, setContractSections] = useState<any[]>([]);
  const [contractMetadata, setContractMetadata] = useState<any>(null);
  
  // Save card info checkbox state
  const [saveCardInfo, setSaveCardInfo] = useState<boolean>(true);
  
  // PayPal customer ID cache (loaded once to avoid repeated DB calls)
  const [paypalCustomerId, setPaypalCustomerId] = useState<string | undefined>(undefined);
  
  // Contract helper function
  const allSectionsInitialed = (): boolean => {
    return contractSections.length > 0 && contractSections.every(section => section.initialed);
  };
  
  // Email validation helper function
  const isValidEmail = (email: string): boolean => {
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    return emailRegex.test(email);
  };
  
  // Helper function to get the current cart for display
  // Uses completed order cart if payment is done, otherwise uses active cart
  const categoryMatches = (category: unknown, target: string): boolean => {
    const normalizedTarget = target.toLowerCase();

    if (Array.isArray(category)) {
      return category.some(cat => String(cat).toLowerCase() === normalizedTarget);
    }

    return String(category ?? '').toLowerCase() === normalizedTarget;
  };

  const isGiftCardProduct = (item: any): boolean =>
    item?.isGiftCard || item?.name?.toLowerCase().includes('gift card');

  const convertLastMinuteAdditionsToCartItems = (): CartItem[] => {
    // Filter inflateables directly to get party essentials
    const partyEssentialsItems = inflateables.filter(item => 
      categoryMatches(item.category, "party-essentials") && 
      !isGiftCardProduct(item)
    );
    
    if (partyEssentialsItems.length === 0) return [];
    
    return Object.entries(lastMinuteAdditions)
      .filter(([_, quantity]) => quantity > 0)
      .map(([itemName, quantity]) => {
        const item = partyEssentialsItems.find(p => p.name === itemName);
        if (!item) return null;
        
        const isWeekend = calendarDateRange[0] && (calendarDateRange[0].getDay() === 0 || calendarDateRange[0].getDay() === 6);
        const price = isWeekend ? item.weekendPrice : item.weekdayPrice;
        
        return {
          id: `party-essential-${itemName}`,
          name: itemName,
          price: price,
          quantity: quantity,
          category: 'party-essentials',
          wetDry: 'N/A',
          wet: false,
          dry: false
        } as CartItem;
      })
      .filter((item): item is CartItem => item !== null);
  };

  const getDisplayCart = (): CartItem[] => {
    const baseCart = paymentCompleted && completedOrderCart.length > 0 ? completedOrderCart : cart;
    
    // Include party essentials in cart display for steps 1 and 4
    if (currentStep === 'cart-delivery' || currentStep === 'payment') {
      const partyEssentialsCartItems = convertLastMinuteAdditionsToCartItems();
      return [...baseCart, ...partyEssentialsCartItems];
    }
    
    return baseCart;
  };

  // Helper function to calculate display price for a cart item including wet surcharge
  const getItemDisplayPrice = (item: CartItem, index: number): number => {
    let basePrice = item.price;
    
    if (item.isGiftCard) {
      return getGiftCardCartValue(item);
    }
    
    if (item.isMembership) {
      return item.price;
    }
    
    // Apply duration multiplier for regular items
    const durationMultiplier = cartSettings.duration ? durationMultipliers[cartSettings.duration] || 1.0 : 1.0;
    let displayPrice = basePrice * durationMultiplier;
    
    // Add wet surcharge if applicable
    const supportsWetDry = item.wetDry === "Wet/Dry";
    if (supportsWetDry && cartSettings.wetDrySelections?.[index] === "Wet") {
      displayPrice += 50;
    }
    
    return displayPrice;
  };

  const getGiftCardCartValue = (item: CartItem): number => {
    const value = Number(item.giftCardValue ?? item.price);
    return Number.isFinite(value) && value >= 50 ? value : 50;
  };

  const updateGiftCardCartValue = (index: number, value: number) => {
    const normalizedValue = Math.max(50, Math.round(value));

    setCart(prevCart => {
      const updatedCart = prevCart.map((cartItem, cartIndex) => (
        cartIndex === index
          ? {
              ...cartItem,
              isGiftCard: true,
              giftCardValue: normalizedValue,
              price: normalizedValue
            }
          : cartItem
      ));

      localStorage.setItem('cart', JSON.stringify(updatedCart));
      return updatedCart;
    });

    cartSettings.updateGiftCardValue(index, normalizedValue);
    setGiftCardValueInputs(prev => ({ ...prev, [index]: String(normalizedValue) }));
  };

  useEffect(() => {
    const nextValues: {[idx: number]: string} = {};
    cart.forEach((item, index) => {
      if (item.isGiftCard) {
        nextValues[index] = String(getGiftCardCartValue(item));
      }
    });
    setGiftCardValueInputs(nextValues);
  }, [cart]);

  const renderGiftCardValueInput = (item: CartItem, index: number, idPrefix = 'gift-card-value') => (
    <div style={{
      display: 'flex',
      alignItems: 'center',
      marginRight: '1rem',
      marginBottom: '0.5rem',
      gap: '0.5rem',
      flexWrap: 'wrap'
    }}>
      <label htmlFor={`${idPrefix}-${index}`} style={{ fontWeight: '500' }}>
        Gift Card Value:
      </label>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
        <span style={{ fontWeight: '500' }}>$</span>
        <input
          id={`${idPrefix}-${index}`}
          type="number"
          min={50}
          step={1}
          inputMode="numeric"
          value={giftCardValueInputs[index] ?? String(getGiftCardCartValue(item))}
          onChange={(e) => {
            const rawValue = e.target.value;
            setGiftCardValueInputs(prev => ({ ...prev, [index]: rawValue }));

            const parsedValue = Number(rawValue);
            if (rawValue !== '' && Number.isFinite(parsedValue) && parsedValue >= 50) {
              updateGiftCardCartValue(index, parsedValue);
            }
          }}
          onBlur={(e) => {
            const parsedValue = Number(e.target.value);
            updateGiftCardCartValue(index, Number.isFinite(parsedValue) ? parsedValue : 50);
          }}
          style={{
            width: '120px',
            padding: '0.5rem',
            borderRadius: '4px',
            border: '1px solid #ddd',
            fontSize: '1rem'
          }}
        />
      </div>
      <span style={{ fontSize: '0.85rem', color: '#666' }}>Minimum $50</span>
    </div>
  );

  const renderBogoGiftCardRecipientPrompt = () => {
    if (!isBogoGiftCardActive || !cart.some(item => item.isGiftCard)) {
      return null;
    }

    const emailIsInvalid = promotionalGiftCardEmail && !isValidEmail(promotionalGiftCardEmail);
    const emailMatchesUser = promotionalGiftCardEmail && user?.email && promotionalGiftCardEmail.toLowerCase() === user.email.toLowerCase();
    const canConfirmEmail = promotionalGiftCardEmail && isValidEmail(promotionalGiftCardEmail) && !emailMatchesUser;

    return (
      <div style={{
        marginBottom: '2rem',
        padding: '1rem',
        backgroundColor: '#fff9c4',
        border: '2px solid #f9ca24',
        borderRadius: '8px'
      }}>
        <h3 style={{ marginBottom: '1rem', color: '#f39801' }}>BOGO Special Offer!</h3>
        <p style={{ color: '#8c6d00', marginBottom: '1rem' }}>
          You qualify for a free ${bogoFreeGiftCardValue.toFixed(2)} gift card with your purchase.
          The promotional gift card must be sent to someone else.
        </p>

        {!promotionalEmailConfirmed ? (
          <>
            <div style={{ marginBottom: '0.5rem' }}>
              <label style={{
                display: 'block',
                marginBottom: '0.5rem',
                fontWeight: 'bold',
                color: '#8c6d00'
              }}>
                Recipient's Email Address (Required):
              </label>
              <input
                type="email"
                placeholder="Enter recipient's email (cannot be your email)"
                value={promotionalGiftCardEmail}
                onChange={(e) => setPromotionalGiftCardEmail(e.target.value)}
                required
                style={{
                  width: '100%',
                  padding: '0.75rem',
                  border: `2px solid ${emailIsInvalid || emailMatchesUser ? '#dc3545' : '#f9ca24'}`,
                  borderRadius: '4px',
                  fontSize: '1rem',
                  backgroundColor: '#fffef5'
                }}
              />
              {emailIsInvalid && (
                <div style={{
                  color: '#dc3545',
                  fontSize: '0.9rem',
                  marginTop: '0.5rem',
                  padding: '0.5rem',
                  backgroundColor: '#f8d7da',
                  borderRadius: '4px'
                }}>
                  Please enter a valid email address.
                </div>
              )}
              {emailMatchesUser && (
                <div style={{
                  color: '#dc3545',
                  fontSize: '0.9rem',
                  marginTop: '0.5rem',
                  padding: '0.5rem',
                  backgroundColor: '#f8d7da',
                  borderRadius: '4px'
                }}>
                  Promotional gift card must be sent to a different email address.
                </div>
              )}
            </div>
            <div style={{ fontSize: '0.85rem', color: '#8c6d00', fontStyle: 'italic', marginBottom: '1rem' }}>
              The promotional gift card will be restricted from use on your account to prevent self-redemption.
            </div>
            <button
              onClick={() => {
                if (!promotionalGiftCardEmail || promotionalGiftCardEmail.trim() === '') {
                  notifications.show({
                    title: 'Email Required',
                    message: 'Please enter a recipient email address for the promotional gift card.',
                    color: 'red',
                  });
                  return;
                }
                if (!isValidEmail(promotionalGiftCardEmail)) {
                  notifications.show({
                    title: 'Invalid Email Format',
                    message: 'Please enter a valid email address.',
                    color: 'red',
                  });
                  return;
                }
                if (promotionalGiftCardEmail.toLowerCase() === user?.email?.toLowerCase()) {
                  notifications.show({
                    title: 'Invalid Email',
                    message: 'Promotional gift card must be sent to a different email address.',
                    color: 'red',
                  });
                  return;
                }
                setPromotionalEmailConfirmed(true);
                notifications.show({
                  title: 'Email Confirmed',
                  message: `Promotional gift card will be sent to ${promotionalGiftCardEmail}`,
                  color: 'green',
                });
              }}
              disabled={!canConfirmEmail}
              style={{
                width: '100%',
                padding: '0.75rem',
                backgroundColor: canConfirmEmail ? '#f9ca24' : '#ccc',
                color: '#333',
                border: 'none',
                borderRadius: '4px',
                fontSize: '1rem',
                fontWeight: 'bold',
                cursor: canConfirmEmail ? 'pointer' : 'not-allowed',
                transition: 'all 0.2s'
              }}
            >
              Confirm Recipient Email
            </button>
          </>
        ) : (
          <div style={{
            padding: '1rem',
            backgroundColor: '#d4edda',
            border: '1px solid #c3e6cb',
            borderRadius: '4px',
            color: '#155724'
          }}>
            <strong>Recipient confirmed:</strong> {promotionalGiftCardEmail}
            <button
              onClick={() => setPromotionalEmailConfirmed(false)}
              style={{
                marginLeft: '1rem',
                padding: '0.25rem 0.5rem',
                backgroundColor: '#6c757d',
                color: 'white',
                border: 'none',
                borderRadius: '3px',
                cursor: 'pointer'
              }}
            >
              Change
            </button>
          </div>
        )}
      </div>
    );
  };

  // Helper function to calculate totals for display
  // Uses the display cart (either active or completed order)
  const getDisplayCartTotal = (): number => {
    const displayCart = getDisplayCart();
    const durationMultiplier = cartSettings.duration ? durationMultipliers[cartSettings.duration] || 1.0 : 1.0;
    return displayCart.reduce((sum, item) => {
      if (item.isGiftCard) {
        return sum + getGiftCardCartValue(item) * item.quantity;
      } else {
        return sum + item.price * item.quantity * durationMultiplier;
      }
    }, 0);
  };

  // Discount management
  const { discounts, activePromoCard, calculateDiscount, getActiveDiscount, markDiscountAsUsed, clearDiscounts } = useDiscounts();
  const [discountCalculation, setDiscountCalculation] = useState<any>({
    discountAmount: 0,
    appliedDiscount: null,
    freeItemId: null,
    addedGiftCards: [],
    hasValidDiscount: false,
    userCanUse: true,
  });

  // Calculate discount whenever cart or dates change
  useEffect(() => {
    const calculateDiscountAsync = async () => {
      console.log('🎯 [CHECKOUT] Calculating discount...');
      // cartTotal will be calculated within this effect from cart
      const tempCartTotal = cart.reduce((sum, item) => {
        if (item.isGiftCard) {
          return sum + getGiftCardCartValue(item) * item.quantity;
        } else {
          return sum + item.price * item.quantity;
        }
      }, 0);
      const calculation = await calculateDiscount(cart, tempCartTotal, calendarDateRange);
      console.log('📊 [CHECKOUT] Discount calculation result:', calculation);
      setDiscountCalculation(calculation);
    };
    
    calculateDiscountAsync();
  }, [cart, calendarDateRange, discounts.sunday10, discounts.freeGame, discounts.bogoGiftCard, activePromoCard]);

  const hasGiftCardInCart = cart.some(item => item.isGiftCard);
  const highestGiftCardValueInCart = cart.reduce((highest, item) => (
    item.isGiftCard ? Math.max(highest, getGiftCardCartValue(item)) : highest
  ), 0);
  const hasBogoGiftCardDiscount =
    (discountCalculation?.hasValidDiscount && discountCalculation?.appliedDiscount === 'bogoGiftCard') ||
    discounts.bogoGiftCard ||
    activePromoCard?.code === 'bogoGiftCard' ||
    activePromoCard?.discountApplication === 'bogo' ||
    /gogo|give one get one/i.test(activePromoCard?.cardText || '');
  const isBogoGiftCardActive = Boolean(hasGiftCardInCart && hasBogoGiftCardDiscount);
  const bogoFreeGiftCard = discountCalculation?.addedGiftCards?.[0] || null;
  const bogoFreeGiftCardValue = Number(
    bogoFreeGiftCard?.giftCardValue ||
    bogoFreeGiftCard?.price ||
    highestGiftCardValueInCart ||
    0
  );

  // Reset promotional email confirmation when BOGO discount is toggled off
  useEffect(() => {
    if (!isBogoGiftCardActive && promotionalEmailConfirmed) {
      setPromotionalEmailConfirmed(false);
    }
  }, [isBogoGiftCardActive, promotionalEmailConfirmed]);

  // Cart settings helper functions and constants
  const locationOptions = [
    "Personal home",
    "Someone else's home",
    "Business",
    "Park",
    "Church/school",
  ];

  const getAvailableDeliveryTimes = () => {
    const timePrices: Record<string, number> = {
      "8am": 40,
      "9am": 30,
      "10am": 20,
      "11am": 10,
      "12pm": 0,
      "1pm": 0,
      "2pm": 0,
      "3pm": 0,
      "4pm": 0,
      "5pm": 0,
    };
    
    const allTimeOptions = [
      { value: "8am", label: "8am (+$40)", hour: 8, price: timePrices["8am"] },
      { value: "9am", label: "9am (+$30)", hour: 9, price: timePrices["9am"] },
      { value: "10am", label: "10am (+$20)", hour: 10, price: timePrices["10am"] },
      { value: "11am", label: "11am (+$10)", hour: 11, price: timePrices["11am"] },
      { value: "12pm", label: "12pm", hour: 12, price: timePrices["12pm"] },
      { value: "1pm", label: "1pm", hour: 13, price: timePrices["1pm"] },
      { value: "2pm", label: "2pm", hour: 14, price: timePrices["2pm"] },
      { value: "3pm", label: "3pm", hour: 15, price: timePrices["3pm"] },
      { value: "4pm", label: "4pm", hour: 16, price: timePrices["4pm"] },
      { value: "5pm", label: "5pm", hour: 17, price: timePrices["5pm"] }
    ];
    
    // If no date selected or not booking for today, show all options
    if (!calendarDateRange[0]) {
      return allTimeOptions;
    }
    
    const bookingDate = new Date(calendarDateRange[0]);
    const today = new Date();
    
    // Reset time for accurate date comparison
    const bookingDateOnly = new Date(bookingDate.getFullYear(), bookingDate.getMonth(), bookingDate.getDate());
    const todayOnly = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    
    // If booking is not for today, show all options
    if (bookingDateOnly.getTime() !== todayOnly.getTime()) {
      return allTimeOptions;
    }
    
    // Booking is for today - filter times that are at least 2 hours from now
    const currentHour = today.getHours();
    const currentMinutes = today.getMinutes();
    const currentTimeInMinutes = currentHour * 60 + currentMinutes;
    const twoHoursFromNow = currentTimeInMinutes + 120; // 2 hours = 120 minutes
    
    return allTimeOptions.filter(timeOption => {
      const deliveryTimeInMinutes = timeOption.hour * 60;
      return deliveryTimeInMinutes >= twoHoursFromNow;
    });
  };

  // Check if all wet/dry selections are complete
  const areWetDrySelectionsComplete = () => {
    return cart.every((item, idx) => {
      // Skip items that don't need wet/dry selection
      if (item.isGiftCard || item.isMembership || item.wetDry !== "Wet/Dry") {
        return true;
      }
      // Check if this item has a wet/dry selection (default to "Dry" if not set)
      const selection = cartSettings.wetDrySelections[idx] || "Dry";
      return selection === "Wet" || selection === "Dry";
    });
  };

  // Checkout step management functions
  const getStepOrder = (): CheckoutStep[] => {
    const hasInflateables = cart.some(item => !item.isGiftCard && !item.isMembership);
    
    console.log('🔍 [GET STEP ORDER] Determining step order');
    console.log('  - cart.length:', cart.length);
    console.log('  - hasInflateables:', hasInflateables);
    console.log('  - cart items:', cart.map(item => ({
      name: item.name,
      isGiftCard: item.isGiftCard,
      isMembership: item.isMembership
    })));
    
    if (!hasInflateables) {
      // Gift cards and/or memberships only: go directly to payment, skip all other steps
      console.log('  ✅ Returning: [\'payment\'] (gift cards only)');
      return ['payment'];
    } else {
      // Has inflateables: cart-delivery -> party-essentials -> contract -> payment
      console.log('  ✅ Returning: full 4-step flow (has rentals)');
      return ['cart-delivery', 'party-essentials', 'contract', 'payment'];
    }
  };
  
  const stepOrder = getStepOrder();
  
  const stepTitles = {
    'cart-delivery': 'Cart & Delivery',
    'party-essentials': 'Party Essentials',
    'contract': 'Contract',
    'payment': 'Payment'
  };

  const goToNextStep = async () => {
    const currentStepOrder = getStepOrder();
    const currentIndex = currentStepOrder.indexOf(currentStep);
    if (currentIndex < currentStepOrder.length - 1) {
      // Validate current step before allowing progression
      if (canProceedFromCurrentStep()) {
        const nextStep = currentStepOrder[currentIndex + 1];
        
        // Special handling for gift card-only and membership-only orders moving to payment
        // Skip booking creation if we're moving to payment from cart-delivery for gift cards
        // (booking will be created after successful payment)
        if (nextStep === 'payment' && !pendingBookingId && currentStep !== 'cart-delivery') {
          const onlyGiftCardsAndMemberships = cart.every(item => item.isGiftCard || item.isMembership);
          if (onlyGiftCardsAndMemberships) {
            // Debug log removed
            try {
              // Always set status to confirmed for gift card/membership-only orders
              const initialStatus = 'confirmed';
              // Debug log removed
              const result = await saveBookingAndContract(initialStatus);
              if (result) {
                const { orderID } = result;
                setPendingBookingId(orderID);
                setContractSigned(true);
                // Debug log removed
              } else {
                alert("Error creating booking. Please try again.");
                return;
              }
            } catch (error) {
              console.error("Error creating gift card/membership booking:", error);
              alert("Error creating booking. Please try again.");
              return;
            }
          }
        }
        
        setCurrentStep(nextStep);
        // Track that this step has been visited
        setVisitedSteps(prev => new Set([...prev, nextStep]));
        // Smoothly scroll to top of page
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    }
  };

  const goToPreviousStep = () => {
    const currentStepOrder = getStepOrder();
    const currentIndex = currentStepOrder.indexOf(currentStep);
    if (currentIndex > 0) {
      setCurrentStep(currentStepOrder[currentIndex - 1]);
      // Smoothly scroll to top of page
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  // Validation functions for step progression
  const cartQuantitiesAvailable = () =>
    [...cart, ...convertLastMinuteAdditionsToCartItems()].every((item, index) =>
      !isPartyEssentialProduct(item) || (item.quantity ?? 1) <= getAvailableQuantityForCartItem(item, index)
    );

  const canProceedFromCurrentStep = () => {
    const hasInflateables = cart.some(item => !item.isGiftCard && !item.isMembership);
    
    switch (currentStep) {
      case 'cart-delivery':
        if (!cartQuantitiesAvailable()) return false;
        // Must have items in cart
        if (cart.length === 0) return false;
        // If has inflateables, must have delivery address, location, all event settings, calculated delivery, AND address confirmed
        if (hasInflateables) {
          return deliveryAddress.trim().length > 0 && 
                 deliveryCost >= 0 && 
                 !calculatingDistance && // Block progression while calculating
                 addressConfirmed && // Require address confirmation
                 cartSettings.location.trim().length > 0 &&
                 cartSettings.duration && 
                 cartSettings.surface && 
                 cartSettings.deliveryTime &&
                 areWetDrySelectionsComplete();
        }
        // For gift cards only, just need cart items
        return true;
      case 'party-essentials':
        return cartQuantitiesAvailable();
      case 'contract':
        return contractSigned; // Allow progression when contract is signed
      default:
        return true;
    }
  };

  const getNextStepButtonText = () => {
    const hasInflateables = cart.some(item => !item.isGiftCard && !item.isMembership);
    
    switch (currentStep) {
      case 'cart-delivery':
        return hasInflateables ? 'Continue to Party Essentials' : 'Proceed to Payment';
      case 'party-essentials':
        return 'Proceed to Contract';
      case 'contract':
        return 'Proceed to Payment';
      default:
        return 'Next';
    }
  };

  const canShowNextButton = () => {
    const hasInflateables = cart.some(item => !item.isGiftCard && !item.isMembership);
    
    const result = (() => {
      switch (currentStep) {
        case 'cart-delivery':
          if (!cartQuantitiesAvailable()) return false;
          // Must have items in cart
          if (cart.length === 0) return false;
          // If has inflateables, must have delivery address, location, all event settings, calculated delivery, AND address confirmed
          if (hasInflateables) {
            return deliveryAddress.trim().length > 0 && 
                   deliveryCost >= 0 &&
                   !calculatingDistance && // Block button while calculating
                   addressConfirmed && // Require address confirmation
                   cartSettings.location.trim().length > 0 &&
                   cartSettings.duration && 
                   cartSettings.surface && 
                   cartSettings.deliveryTime &&
                   areWetDrySelectionsComplete();
          }
          // For gift cards only, just need cart items
          return true;
        case 'party-essentials':
          // Party essentials are optional, always allow progression
          return cartQuantitiesAvailable();
        default:
          return false;
      }
    })();
    
    return result;
  };

  // Handle cart changes and adjust current step if needed
  useEffect(() => {
    const currentStepOrder = getStepOrder();
    
    // If current step is not in the new step order, adjust to a valid step
    if (!currentStepOrder.includes(currentStep)) {
      // If we're on party-essentials or contract but cart only has gift cards/memberships, skip to payment
      if (currentStep === 'party-essentials' || currentStep === 'contract') {
        const hasInflateables = cart.some(item => !item.isGiftCard && !item.isMembership);
        if (!hasInflateables) {
          // Debug log removed
          setCurrentStep('payment');
          setVisitedSteps(prev => new Set([...prev, 'payment']));
          // Scroll to top of page
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
      }
    }
  }, [cart, currentStep]);

  // Handle payment type when cart changes
  useEffect(() => {
    // If cart only has gift cards, force full payment
    if (!hasInflatables() && paymentType === 'deposit') {
      setPaymentType('full');
    }
  }, [cart, paymentType]);

  // Load booking from URL parameter for payment completion
  const loadBookingFromUrl = async (bookingId: string) => {
    setLoadingBookingFromUrl(true);
    
    try {
      console.log('🔍 [BOOKING LOAD DEBUG] Loading booking ID:', bookingId);
      
      // Sanitize booking ID for Firebase path compatibility
      // Firebase paths cannot contain ".", "#", "$", "[", or "]"
      const sanitizedBookingId = bookingId.replace(/[\.\#\$\[\]]/g, '_');
      console.log('🔧 [BOOKING LOAD DEBUG] Sanitized booking ID:', sanitizedBookingId);
      
      // Try to load as orderID first (new structure) - use original ID
      let bookingData = await loadBookingData(bookingId);
      let contractData: ContractData | null = null;
      
      if (bookingData) {
        // New structure: load contract by orderID
        contractData = await loadContractByOrderID(bookingId);
        
        if (!contractData?.signature?.signatureData?.trim() || contractData.contractStatus === 'unsigned') {
          throw new Error("A signed contract is required for this booking");
        }
        
        // Verify booking is available for payment (deferred or pending)
        if (bookingData.status !== 'deferred' && bookingData.status !== 'pending' && bookingData.status !== 'deposited' &&
            !(paymentBooking === bookingId && bookingData.status === 'confirmed')) {
          throw new Error("Booking is not available for payment");
        }
        
        // Set state from new structure
        setPendingBookingId(bookingId); // This is now orderID
        setContractSigned(true);
        setBookingLoadedFromUrl(true);
        
        // Populate customer initials and signature from contract data
        if (contractData.initials) {
          setCustomerInitials(contractData.initials);
        }
        
        if (contractData.signature?.signatureData) {
          setTypedSignature(contractData.signature.signatureData);
        }
        
        // Set contract sections from contract data
        if (contractData.agreementSections) {
          setContractSections(contractData.agreementSections);
        }

        // Restore cart from booking data
        if (bookingData.orderDetails?.items) {
          const restoredCart = bookingData.orderDetails.items.map((item, index) => ({
            id: `${item.name.toLowerCase().replace(/[^a-z0-9]/g, '-')}-${index}`,
            name: item.name,
            price: item.price,
            quantity: item.quantity,
            category: 'inflateable', // Default category
            wetDry: (item as any).wetDry || 'Wet/Dry',
            wet: true,
            dry: true
          }));
          
          setCart(restoredCart);
          
          notifications.show({
            title: '🛒 Cart Restored',
            message: `Restored ${restoredCart.length} items from your booking.`,
            color: 'blue',
            autoClose: 3000,
          });
        }

        // Restore delivery address from booking
        if (bookingData.orderDetails?.deliveryAddress) {
          setDeliveryAddress(bookingData.orderDetails.deliveryAddress);
          localStorage.setItem('deliveryAddress', bookingData.orderDetails.deliveryAddress);
        }

        // Restore cart settings from booking
        if (bookingData.orderDetails) {
          const bookingSettings = bookingData.orderDetails;
          
          // Update cart settings if available
          if (bookingSettings.duration && cartSettings.duration !== bookingSettings.duration) {
            cartSettings.setDuration(bookingSettings.duration);
          }
          if (bookingSettings.surface && cartSettings.surface !== bookingSettings.surface) {
            cartSettings.setSurface(bookingSettings.surface);
          }
          if (bookingSettings.deliveryTime && cartSettings.deliveryTime !== bookingSettings.deliveryTime) {
            cartSettings.setDeliveryTime(bookingSettings.deliveryTime);
          }
          if (bookingSettings.location && cartSettings.location !== bookingSettings.location) {
            cartSettings.setLocation(bookingSettings.location);
          }
        }

        // Parse and restore date range if available
        if (bookingData.orderDetails?.eventDate) {
          try {
            const eventDateStr = bookingData.orderDetails.eventDate;
            if (eventDateStr.includes(' - ')) {
              const [startDateStr, endDateStr] = eventDateStr.split(' - ');
              const startDate = new Date(startDateStr);
              const endDate = new Date(endDateStr);
              
              if (!isNaN(startDate.getTime()) && !isNaN(endDate.getTime())) {
                setCalendarDateRange([startDate, endDate]);
                localStorage.setItem('calendarDateRange', JSON.stringify([startDate.toISOString(), endDate.toISOString()]));
              }
            }
          } catch (dateError) {
            console.warn("Could not parse event date from booking:", dateError);
          }
        }
        
        if (paymentBooking === bookingId) {
          const payment = bookingData.paymentDetails;
          const total = payment.totalAmount ?? bookingData.orderDetails.totalAmount;
          const paid = payment.totalPaid ?? (payment.remainingBalance != null ? total - payment.remainingBalance : payment.depositAmount ?? 0);
          setOriginalBookingTotal(total);
          setActualAmountPaid(Math.max(0, paid));
          setPaymentType('full');
          setEventNotes(bookingData.orderDetails.notes || '');
        }
        // Restore payment information if deposit was already paid
        if (paymentBooking !== bookingId && bookingData.status === 'deposited' && bookingData.paymentDetails) {
          const depositAlreadyPaid = bookingData.paymentDetails.depositAmount || 0;
          if (depositAlreadyPaid > 0) {
            setActualAmountPaid(depositAlreadyPaid);
            setPaymentType('full'); // Remaining balance is always full payment of what's left
            // Store the original booking total (which already includes tax) to avoid recalculating
            const originalTotal = bookingData.orderDetails?.totalAmount || bookingData.paymentDetails.totalAmount || 0;
            setOriginalBookingTotal(originalTotal);
            console.log(`💰 [BOOKING LOAD] Deposit already paid: $${depositAlreadyPaid.toFixed(2)}, Original total: $${originalTotal.toFixed(2)}`);
          }
          
          // Restore tip if it was included in the deposit
          if (bookingData.paymentDetails.tip) {
            setTipAmount(bookingData.paymentDetails.tip);
          }
        }
        
        // Debug log removed:", bookingId);
        
      } else {
        // Fallback: try loading from old structure (legacy contracts)
        console.log('📁 [BOOKING LOAD DEBUG] Trying legacy structure with sanitized ID:', sanitizedBookingId);
        const database = getDatabase();
        
        // Since Firebase paths can't contain $, #, ., [, ], we use the sanitized version
        const contractRef = ref(database, `contracts/${sanitizedBookingId}`);
        const snapshot = await get(contractRef);
        
        if (!snapshot.exists()) {
          throw new Error(`Booking not found. The booking ID '${bookingId}' may contain invalid characters. Please contact support with this booking ID.`);
        }
        
        const legacyBookingData = snapshot.val() as ContractMetadata;
        
        // Verify booking is available for payment (deferred or pending)
        if (legacyBookingData.status !== 'deferred' && legacyBookingData.status !== 'pending' && legacyBookingData.status !== 'deposited') {
          throw new Error("Booking is not available for payment");
        }
        
        if (!legacyBookingData.signature?.signatureData?.trim()) {
          throw new Error("A signed contract is required for this booking");
        }
        // Load legacy booking data into checkout state
        setContractMetadata(legacyBookingData);
        setPendingBookingId(bookingId); // Keep original ID for display
        setContractSigned(true);
        setBookingLoadedFromUrl(true);
        
        console.log('✅ [BOOKING LOAD DEBUG] Successfully loaded from legacy structure');

        // Populate customer initials from legacy booking data
        if (legacyBookingData.initials) {
          setCustomerInitials(legacyBookingData.initials);
        }
        
        // Populate signature from legacy booking data
        if (legacyBookingData.signature?.signatureData) {
          setTypedSignature(legacyBookingData.signature.signatureData);
        }
        
        // Set contract sections from legacy booking data
        if (legacyBookingData.agreementSections) {
          setContractSections(legacyBookingData.agreementSections);
        }

        // Restore cart from legacy booking data
        if (legacyBookingData.orderDetails?.items) {
          const restoredCart = legacyBookingData.orderDetails.items.map((item: any, index: number) => ({
            id: `${item.name.toLowerCase().replace(/[^a-z0-9]/g, '-')}-${index}`,
            name: item.name,
            price: item.price,
            quantity: item.quantity,
            category: 'inflateable', // Default category
            wetDry: (item as any).wetDry || 'Wet/Dry',
            wet: true,
            dry: true
          }));
          
          setCart(restoredCart);
          
          notifications.show({
            title: '🛒 Cart Restored',
            message: `Restored ${restoredCart.length} items from your booking.`,
            color: 'blue',
            autoClose: 3000,
          });
        }

        // Restore delivery address from legacy booking
        if (legacyBookingData.deliveryAddress) {
          setDeliveryAddress(legacyBookingData.deliveryAddress);
          localStorage.setItem('deliveryAddress', legacyBookingData.deliveryAddress);
        }

        // Parse and restore date range from legacy booking if available
        if (legacyBookingData.eventDate) {
          try {
            const eventDateStr = legacyBookingData.eventDate;
            if (eventDateStr.includes(' - ')) {
              const [startDateStr, endDateStr] = eventDateStr.split(' - ');
              const startDate = new Date(startDateStr);
              const endDate = new Date(endDateStr);
              
              if (!isNaN(startDate.getTime()) && !isNaN(endDate.getTime())) {
                setCalendarDateRange([startDate, endDate]);
                localStorage.setItem('calendarDateRange', JSON.stringify([startDate.toISOString(), endDate.toISOString()]));
              }
            }
          } catch (dateError) {
            console.warn("Could not parse event date from legacy booking:", dateError);
          }
        }
        
        // Debug log removed:", bookingId);
      }

      // Handle special case for deferred bookings
      const currentStatus = bookingData?.status || contractMetadata?.status;
      if (currentStatus === 'deferred') {
        // Check if the deferred booking is approved
        const isApproved = bookingData?.approved === true;
        
        if (!isApproved) {
          // Booking is deferred but not approved yet
          notifications.show({
            title: '⏰ Booking Not Ready',
            message: `This booking is awaiting approval and cannot be paid for yet. Please check back later or contact us.`,
            color: 'orange',
            autoClose: 8000,
          });
          navigate('/profile');
          return;
        }
        
        // If approved, treat it as a normal booking (not deferred for UI purposes)
        setIsDeferredBooking(false);
        
        // Show special message for approved deferred bookings
        notifications.show({
          title: '✅ Deferred Booking Approved',
          message: `This booking has been approved and is now ready for payment.`,
          color: 'green',
          autoClose: 8000,
        });
      } else {
        setIsDeferredBooking(false);
      }
      
      // Navigate directly to payment step
      setCurrentStep('payment');
      setVisitedSteps(prev => new Set([...prev, 'payment']));
      
      // Scroll to top of page
      window.scrollTo({ top: 0, behavior: 'smooth' });
      
      notifications.show({
        title: '✅ Booking Loaded',
        message: 'Your booking has been loaded. You can now complete payment.',
        color: 'green',
        autoClose: 5000,
      });
      
    } catch (error) {
      console.error("Error loading booking:", error);
      notifications.show({
        title: '❌ Error Loading Booking',
        message: 'Could not load booking. Please check the link or contact support.',
        color: 'red',
        autoClose: 8000,
      });
      navigate('/');
    } finally {
      setLoadingBookingFromUrl(false);
    }
  };

  // Check for booking ID in URL parameters on component mount
  useEffect(() => {
    const urlParams = new URLSearchParams(window.location.search);
    const bookingId = urlParams.get('booking');
    
    if (user && bookingId && !bookingLoadedFromUrl) {
      loadBookingFromUrl(bookingId);
    }
  }, [user, bookingLoadedFromUrl]);

  // Track deliveryAddress state changes for debugging
  useEffect(() => {
    // Debug log removed
  }, [deliveryAddress]);

  // Handle contract validation changes
  const handleContractValidationChange = useCallback((isValid: boolean, contractData: any) => {
    setIsContractValid(isValid);
    setContractValidData(contractData);
  }, []);

  // Handle contract completion - called by ContractSigning component
  const handleContractCompletion = async (contractData: { 
    sections: any[], 
    signature: string, 
    initials: string 
  }) => {
    // Contract completed by component, proceeding with booking
    
    try {
      // Determine initial booking status based on event date
      const eventDateString = calendarDateRange[0]?.toLocaleDateString() || '';
      const isWithinTwoDays = isCurrentBookingWithinTwoDays();
      
      // Check if cart only contains gift cards and/or memberships
      const onlyGiftCards = cart.every(item => item.isGiftCard || item.isMembership);
      
      // Determine initial status - deferred if within 2 days AND has inflateables, otherwise proceed to payment
      const needsPhoneCall = isWithinTwoDays && !onlyGiftCards;
      const initialStatus = needsPhoneCall ? 'deferred' : 'pending';
      
      // Event date check
      
      // Save contract and booking with determined status
      const result = await saveBookingAndContract(initialStatus, 'full', 0, undefined, undefined, undefined, contractData);
      if (result) {
        const { orderID, contractID } = result;
        setPendingBookingId(orderID); // Store orderID for payment processing
        
        // Use flushSync to ensure state update completes before navigation
        flushSync(() => {
          setContractSigned(true);
        });
        
        // Set phone call requirement flag - only if within 2 days AND has inflateables
        setRequiresPhoneCall(needsPhoneCall);
        
        if (needsPhoneCall) {
          // Debug log removed
        } else if (isWithinTwoDays && onlyGiftCards) {
          // Debug log removed
        } else {
          // Debug log removed
        }
        
        // Direct navigation to payment step to avoid state dependency issues
        setCurrentStep('payment');
        setVisitedSteps(prev => new Set([...prev, 'payment']));
        
        // Scroll to top of page
        window.scrollTo({ top: 0, behavior: 'smooth' });
        
        // Navigated directly to payment step
      } else {
        alert("Error saving booking. Please try again.");
      }
    } catch (error) {
      console.error("Error completing contract:", error);
      alert("Error saving booking. Please try again.");
    }
  };

  // Authentication guard
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (u) => {
      if (!u) {
        // User not logged in, redirect to login with auto-signup parameter
        const returnTo = paymentBooking ? `${window.location.pathname}${window.location.search}` : '';
        navigate(returnTo ? `/?signup=true&returnTo=${encodeURIComponent(returnTo)}` : "/?signup=true");
        return;
      }
      setUser(u);
      setLoading(false);
    });

    return () => unsubscribe();
  }, [navigate]);

  // Load user profile data
  useEffect(() => {
    const loadUserProfile = async () => {
      if (!user) return;
      
      try {
        const userDocRef = doc(firestore, "users", user.uid);
        const userDoc = await getDoc(userDocRef);
        if (userDoc.exists()) {
          setUserProfile(userDoc.data());
        }
      } catch (error) {
        console.error("Error loading user profile:", error);
      }
    };

    loadUserProfile();
  }, [user]);

  // Check for resumed booking and load it
  useEffect(() => {
    const checkResumedBooking = async () => {
      if (!user) return;
      
      if (new URLSearchParams(window.location.search).has('booking')) return;
      const resumeBookingId = localStorage.getItem('resumeBookingId');
      if (resumeBookingId && !pendingBookingId) {
        try {
          // Debug log removed
          const booking = await loadBookingData(resumeBookingId);
          
          if (booking && booking.customerID === user.uid) {
            const manualBooking = booking.source === 'dashboard' ||
              (!booking.source && booking.scheduling && booking.paymentDetails?.subtotal != null);
            if (manualBooking) {
              const contract = await loadContractByOrderID(resumeBookingId);
              if (!contract?.signature?.signatureData?.trim() || contract.contractStatus === 'unsigned') {
                localStorage.removeItem('resumeBookingId');
                notifications.show({ title: 'Signature required', message: 'Use the contract link from Jump CSRA to sign before paying.', color: 'orange' });
                return;
              }
            }
            // Check if booking is already completed or confirmed - can't resume completed bookings
            // Note: Deferred bookings should be handled separately through the profile page
            const bookingStatus = booking.status || 'pending';
            // Debug log removed
            
            if (bookingStatus === 'completed') {
              console.warn('⚠️ [RESUME] Cannot resume completed booking:', resumeBookingId, 'Status:', bookingStatus);
              localStorage.removeItem('resumeBookingId');
              
              notifications.show({
                title: '⚠️ Booking Already Completed',
                message: `Booking #${resumeBookingId} is already completed. You cannot resume completed bookings.`,
                color: 'orange',
                autoClose: 8000,
              });
              
              // Redirect to home page since this booking can't be resumed
              return;
            }
            
            // Check if booking is deferred - should not be resumed through this flow
            if (bookingStatus === 'deferred') {
              console.warn('⚠️ [RESUME] Cannot resume deferred booking through this flow:', resumeBookingId, 'Status:', bookingStatus);
              localStorage.removeItem('resumeBookingId');
              
              notifications.show({
                title: '⏰ Deferred Booking',
                message: `Booking #${resumeBookingId} is deferred. Please manage it from your profile page.`,
                color: 'yellow',
                autoClose: 8000,
              });
              
              // Redirect to profile page
              return;
            }
            
            // Check if booking is in a resumable state (pending, confirmed)
            // Note: confirmed bookings can be resumed if they need remaining payment (deposit scenario)
            if (bookingStatus === 'cancelled') {
              console.warn('⚠️ [RESUME] Booking is cancelled and cannot be resumed:', resumeBookingId, 'Status:', bookingStatus);
              localStorage.removeItem('resumeBookingId');
              
              notifications.show({
                title: '❌ Cannot Resume Cancelled Booking',
                message: `Booking #${resumeBookingId} has been cancelled and cannot be resumed.`,
                color: 'red',
                autoClose: 8000,
              });
              
              return;
            }
            
            // Debug log removed
            setPendingBookingId(resumeBookingId);
            
            // Set as not deferred since deferred bookings are handled separately
            setIsDeferredBooking(false);
            
            // Restore cart from booking data - always try this for resumed bookings
            // Debug log removed
            if (booking.orderDetails?.items) {
              // Debug log removed
              // Debug log removed
              // Debug log removed
              
              // Convert booking items back to cart format
              const restoredCart = booking.orderDetails.items.map((item, index) => ({
                id: `${item.name.toLowerCase().replace(/[^a-z0-9]/g, '-')}-${index}`,
                name: item.name,
                price: item.price,
                quantity: item.quantity,
                category: 'inflateable', // Default category
                wetDry: (item as any).wetDry || 'Wet/Dry', // Use saved wetDry or default
                wet: true,
                dry: true
              }));
              
              // Debug log removed
              setCart(restoredCart);
              
              // Debug log removed
              
              notifications.show({
                title: '🛒 Cart Restored',
                message: `Restored ${restoredCart.length} items from your booking.`,
                color: 'blue',
                autoClose: 3000,
              });
            } else {
              console.warn('⚠️ [CART RESTORE] Cannot restore cart - no items in booking orderDetails');
              // Debug log removed
            }
            
            // Bookings are created after contract signing, so go directly to payment step
            setCurrentStep('payment');
            setVisitedSteps(new Set(['cart-delivery', 'party-essentials', 'contract', 'payment']));
            setContractSigned(true);
            
            // Scroll to top of page
            window.scrollTo({ top: 0, behavior: 'smooth' });
            
            // Restore tip if it was set
            if (booking.paymentDetails?.tip) {
              setTipAmount(booking.paymentDetails.tip);
            }

            // Restore event notes if they were set
            if (booking.orderDetails?.notes) {
              setEventNotes(booking.orderDetails.notes);
            }
            
            // Clear the resume flag
            localStorage.removeItem('resumeBookingId');
            // Debug log removed
            
            notifications.show({
              title: '📝 Booking Resumed',
              message: `Successfully loaded your incomplete booking #${resumeBookingId} (${bookingStatus}). Please complete payment.`,
              color: 'green',
              autoClose: 5000,
            });
            
            // Debug log removed
          } else {
            console.warn('❌ [RESUME] Resume booking not found or not owned by user:', resumeBookingId);
            localStorage.removeItem('resumeBookingId');
            
            notifications.show({
              title: '❌ Booking Not Found',
              message: 'The booking you tried to resume could not be found or does not belong to you.',
              color: 'red',
              autoClose: 8000,
            });
          }
        } catch (error) {
          console.error('❌ [RESUME] Error resuming booking:', error);
          localStorage.removeItem('resumeBookingId');
          
          notifications.show({
            title: '❌ Resume Error',
            message: 'An error occurred while trying to resume your booking.',
            color: 'red',
            autoClose: 8000,
          });
        }
      }
    };

    checkResumedBooking();
  }, [user, pendingBookingId]);

  // Load user wallet data  
  useEffect(() => {
    const loadWallet = async () => {
      if (!user) return;
      
      try {
        const wallet = await getUserWallet(user.uid);
        setUserWallet(wallet);
      } catch (error) {
        console.error("Error loading user wallet:", error);
        setUserWallet(null);
      }
    };

    loadWallet();
  }, [user]);

  // Load PayPal customer ID for card vaulting (cached to prevent repeated DB calls)
  useEffect(() => {
    const loadPayPalCustomerId = async () => {
      if (!user || !saveCardInfo) {
        setPaypalCustomerId(undefined);
        return;
      }
      
      try {
        const paymentInfo = await getUserPaymentInfo(user.uid);
        setPaypalCustomerId(paymentInfo?.paypalCustomerId);
        console.log('💳 Loaded PayPal customer ID:', paymentInfo?.paypalCustomerId || 'None (first-time)');
      } catch (error) {
        console.error("Error loading PayPal customer ID:", error);
        setPaypalCustomerId(undefined);
      }
    };

    loadPayPalCustomerId();
  }, [user, saveCardInfo]); // Re-load when user changes or when checkbox is toggled

  // Save delivery address to localStorage when it changes
  useEffect(() => {
    console.log('🔍 [ADDRESS DEBUG] deliveryAddress state changed:', deliveryAddress);
    if (deliveryAddress.trim().length > 0) {
      localStorage.setItem('deliveryAddress', deliveryAddress);
      console.log('  - Saved to localStorage');
    }
  }, [deliveryAddress]);

  // Load delivery address from localStorage on component mount
  useEffect(() => {
    // Disabled auto-fill from saved deliveryAddress in localStorage
    // if (!loading && user) {
    //   const savedDeliveryAddress = localStorage.getItem('deliveryAddress');
    //   console.log('🔍 [ADDRESS DEBUG] Load from localStorage effect triggered');
    //   console.log('  - savedDeliveryAddress:', savedDeliveryAddress);
    //   console.log('  - current deliveryAddress:', deliveryAddress);
    //   if (savedDeliveryAddress && !deliveryAddress) {
    //     console.log('  - Loading saved address:', savedDeliveryAddress);
    //     setDeliveryAddress(savedDeliveryAddress);
    //   }
    // }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, user]); // Only run when loading/user changes, not deliveryAddress

  // Load cart and settings from localStorage
  useEffect(() => {
    if (!loading && user) {
      // Debug log removed
      
      // Check if we're resuming a booking - if so, delay cart loading
      const resumeBookingId = localStorage.getItem('resumeBookingId');
      if (resumeBookingId) {
        // Debug log removed
        return; // Don't load cart from localStorage if resuming booking
      }
      
      // Check if we have a booking URL parameter - if so, delay cart loading
      const urlParams = new URLSearchParams(window.location.search);
      const bookingUrlParam = urlParams.get('booking');
      if (bookingUrlParam) {
        console.log('🔍 [CART LOAD] Booking URL parameter detected, skipping cart load from localStorage');
        return; // Don't load cart from localStorage if we're loading from URL
      }
      
      // Load cart from localStorage
      const savedCart = localStorage.getItem("cart");
      if (savedCart) {
        try {
          const parsedCart = JSON.parse(savedCart);
          
          // Fix any gift cards that have incorrect isGiftCard flag
          const fixedCart = parsedCart.map((item: CartItem) => {
            const isGiftCard = item.name?.toLowerCase().includes('gift card') || item.isGiftCard;
            if (isGiftCard) {
              const giftCardValue = Number(item.giftCardValue ?? item.price);
              const normalizedGiftCardValue = Number.isFinite(giftCardValue) && giftCardValue >= 50 ? giftCardValue : 50;
              if (!item.isGiftCard || item.giftCardValue !== normalizedGiftCardValue || item.price !== normalizedGiftCardValue) {
              console.log('🔧 [CART FIX] Fixing gift card flag for:', item.name);
                return {
                  ...item,
                  isGiftCard: true,
                  giftCardValue: normalizedGiftCardValue,
                  price: normalizedGiftCardValue
                };
              }
            }
            return item;
          });
          
          console.log('🔍 [CART LOAD] Loaded cart from localStorage:', fixedCart);
          console.log('  - Cart items:', fixedCart.map((item: CartItem) => ({
            name: item.name,
            isGiftCard: item.isGiftCard,
            isMembership: item.isMembership,
            category: item.category
          })));
          
          setCart(fixedCart);
          
          // Save fixed cart back to localStorage
          if (JSON.stringify(parsedCart) !== JSON.stringify(fixedCart)) {
            localStorage.setItem('cart', JSON.stringify(fixedCart));
            console.log('✅ [CART FIX] Updated localStorage with corrected gift card flags');
          }
        } catch (error) {
          console.error("❌ [CART LOAD] Error parsing cart from localStorage:", error);
          setCart([]);
        }
      } else {
        console.log('🔍 [CART LOAD] No cart found in localStorage');
      }
      
      // Load calendar date range from localStorage
      const savedDateRange = localStorage.getItem("calendarDateRange");
      if (savedDateRange) {
        try {
          const parsed = JSON.parse(savedDateRange);
          const range: [Date | null, Date | null] = [
            parsed[0] ? new Date(parsed[0]) : null,
            parsed[1] ? new Date(parsed[1]) : null,
          ];
          setCalendarDateRange(range);
          // Debug log removed
        } catch (error) {
          console.error("❌ [CART LOAD] Error parsing date range from localStorage:", error);
        }
      }
    }
  }, [loading, user, bookingLoadedFromUrl]);

  // Get party essentials for carousel (must be defined before useEffect that uses it)
  const partyEssentials = inflateables.filter(item => 
    categoryMatches(item.category, "party-essentials") && 
    !isGiftCardProduct(item) // Exclude gift cards from last-minute additions
  );

  useEffect(() => {
    setAvailabilityResult(null);
    setAvailabilityFailed(false);
    if (!availabilityStart || !availabilityEnd || partyEssentials.length === 0) {
      setLoadingAvailability(false);
      return;
    }

    const dateKey = (date: Date) =>
      [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
    const getAvailability = httpsCallable<
      { start: string; end: string },
      { itemName: string; availableQuantity: number }[]
    >(functions, 'getPartyEssentialsAvailability', { timeout: 15000 });

    let cancelled = false;
    setLoadingAvailability(true);
    getAvailability({
      start: dateKey(availabilityStart),
      end: dateKey(rentalDuration ? calculateEndDate(availabilityStart, rentalDuration) : availabilityEnd),
    }).then(({ data }) => {
      if (!cancelled) setAvailabilityResult({
        start: availabilityStart,
        end: availabilityEnd,
        duration: rentalDuration,
        counts: new Map(data.map(item => [item.itemName, item.availableQuantity])),
      });
    }).catch(error => {
      if (!cancelled) {
        setAvailabilityFailed(true);
        console.warn('Unable to check party essentials availability:', error);
      }
    }).finally(() => {
      if (!cancelled) setLoadingAvailability(false);
    });

    return () => { cancelled = true; };
  }, [availabilityStart, availabilityEnd, rentalDuration, partyEssentials.length, availabilityAttempt]);

  // Update carousel scroll position when party essentials step is active
  useEffect(() => {
    if (currentStep === 'party-essentials' && carouselRef.current) {
      // Use setTimeout to ensure the carousel is fully rendered
      const timer = setTimeout(() => {
        updateCarouselScrollPosition();
        // Force a re-render by updating the scroll position state
        if (carouselRef.current) {
          setCarouselScrollPosition(carouselRef.current.scrollLeft);
        }
      }, 0);
      
      return () => clearTimeout(timer);
    }
  }, [currentStep, partyEssentials.length]);

  // Check available durations when selected date or cart changes
  useEffect(() => {
    if (calendarDateRange[0]) {
      checkAvailableDurations(calendarDateRange[0]);
    }
  }, [calendarDateRange[0], cart]);

  // Load pricing rates from dashboard when dates change
  useEffect(() => {
    const loadPricingRates = async () => {
      if (!calendarDateRange[0]) {
        setAppliedRates([]);
        return;
      }

      setLoadingRates(true);
      try {
        const database = getDatabase();
        const ratesRef = ref(database, 'dashboardInformation/rates');
        const snapshot = await get(ratesRef);

        if (!snapshot.exists()) {
          setAppliedRates([]);
          setLoadingRates(false);
          return;
        }

        const ratesData = snapshot.val();
        const ratesArray: PricingRate[] = Object.entries(ratesData).map(([id, data]: [string, any]) => ({
          id,
          name: data.name || 'Pricing Adjustment',
          type: data.type || 'number',
          amount: data.amount || 0,
          active: data.active || false,
          startDate: data.startDate || '',
          endDate: data.endDate || ''
        }));

        setDashboardRates(ratesArray);

        // Calculate which rates apply
        const eventStartTime = calendarDateRange[0].getTime();
        const applicableRates = ratesArray.filter(rate => {
          if (!rate.active) return false;
          
          const rateStart = new Date(rate.startDate).getTime();
          const rateEnd = new Date(rate.endDate).getTime();
          
          return eventStartTime >= rateStart && eventStartTime <= rateEnd;
        });

        setAppliedRates(
          applicableRates.map(rate => ({
            name: rate.name,
            adjustment: rate.amount,
            type: rate.type
          }))
        );
      } catch (error) {
        console.error('Error loading pricing rates:', error);
        setAppliedRates([]);
      } finally {
        setLoadingRates(false);
      }
    };

    loadPricingRates();
  }, [calendarDateRange[0]]);

  // Current cart state debug removed
  // Validate and clean cart when dates change
  useEffect(() => {
    const validateCart = async () => {
      // Only validate if we have both start and end dates and cart items
      if (calendarDateRange[0] && calendarDateRange[1] && cart.length > 0) {
        // Debug log removed, '-', calendarDateRange[1].toLocaleDateString());
        
        try {
          // Import the validation function
          const { validateAndCleanCart } = await import('../utils/bookingUtils');
          
          const validatedCart = await validateAndCleanCart(
            cart,
            calendarDateRange[0],
            calendarDateRange[1],
            (removedItems) => {
              // Show notification about removed items
              if (removedItems.length > 0) {
                const itemNames = removedItems.map(item => item.name).join(', ');
                notifications.show({
                  title: '⚠️ Items Removed from Cart',
                  message: `The following items were removed because they are not available for your selected dates: ${itemNames}`,
                  color: 'yellow',
                  autoClose: 8000,
                });
              }
            },
            pendingBookingId || undefined // Exclude current booking from availability check
          );
          
          // Update cart if items were removed
          if (validatedCart.length !== cart.length) {
            setCart(validatedCart);
            localStorage.setItem('cart', JSON.stringify(validatedCart));
            // Debug log removed
          }
          
        } catch (error) {
          console.error('❌ Error validating cart:', error);
        }
      }
    };
    
    validateCart();
  }, [calendarDateRange[0], calendarDateRange[1], pendingBookingId]); // Added pendingBookingId to dependencies

  // Pricing calculations (copied from CartSidebar logic)
  const surfacePrices: Record<string, number> = {
    "grass-stakes": 0,
    "grass-sandbags": 50,
    "concrete": 50,
    "indoor": 50,
  };
  
  const timePrices: Record<string, number> = {
    "8am": 40,
    "9am": 30,
    "10am": 20,
    "11am": 10,
    "12pm": 0,
    "1pm": 0,
    "2pm": 0,
    "3pm": 0,
    "4pm": 0,
    "5pm": 0,
    "": 0,
  };
  
  const durationMultipliers: Record<string, number> = {
    "4hours": 0.9,  // 10% discount
    "24hours": 1.0, // Base price
    "24hours-pickup6": 1.0, // Base price + $10 pickup fee
    "24hours-pickup7": 1.0, // Base price + $20 pickup fee
    "24hours-pickup8": 1.0, // Base price + $30 pickup fee
    "48hours": 1.5, // 50% increase
  };

  // Pickup time fees for 24-hour duration options
  const pickupTimeFees: Record<string, number> = {
    "24hours-pickup6": 20,
    "24hours-pickup7": 30,
    "24hours-pickup8": 40,
  };

  // Calculate total rate adjustments (non-compounding - each applied to original base price)
  // For number type rates: multiply by rental item quantity
  // For percent type rates: apply to base amount
  const calculateRateAdjustments = (baseAmount: number, rentalItemQuantity: number = 1): { totalAdjustment: number; breakdown: Array<{ name: string; amount: number }> } => {
    const breakdown: Array<{ name: string; amount: number }> = [];
    let totalAdjustment = 0;

    dashboardRates.forEach(rate => {
      if (!rate.active) return;
      
      const eventStartTime = calendarDateRange[0]?.getTime();
      if (!eventStartTime) return;
      
      const rateStart = new Date(rate.startDate).getTime();
      const rateEnd = new Date(rate.endDate).getTime();
      
      if (eventStartTime < rateStart || eventStartTime > rateEnd) return;
      
      let adjustment = 0;
      if (rate.type === 'number') {
        // Number type: apply per rental item/product
        adjustment = rate.amount * rentalItemQuantity;
      } else if (rate.type === 'percent') {
        // Percent type: apply to total base price
        adjustment = baseAmount * (rate.amount / 100);
      }
      
      if (adjustment > 0) {
        breakdown.push({ name: rate.name, amount: adjustment });
        totalAdjustment += adjustment;
      }
    });

    return { totalAdjustment, breakdown };
  };

  // Calculate cart total including last-minute additions
  const durationMultiplier = cartSettings.duration ? durationMultipliers[cartSettings.duration] || 1.0 : 1.0;
  
  // Check if cart contains a membership (for discount calculation)
  const hasMembership = cart.some(item => item.isMembership);
  
  // Calculate base cart total (before rates applied) for rental items only
  const cartTotalBeforeRates = cart.reduce((sum, item, index) => {
    let itemTotal: number;
    if (item.isGiftCard) {
      itemTotal = getGiftCardCartValue(item) * item.quantity;
    } else if (item.isMembership) {
      // Membership items don't get duration multiplier or other discounts
      itemTotal = item.price * item.quantity;
    } else {
      // Regular items with duration multiplier
      itemTotal = item.price * item.quantity * durationMultiplier;
      
      // Add wet surcharge if applicable (same logic as CartSidebar)
      const supportsWetDry = item.wetDry === "Wet/Dry";
      if (supportsWetDry && cartSettings.wetDrySelections?.[index] === "Wet") {
        const wetSurcharge = 50 * item.quantity;
        itemTotal += wetSurcharge;
      }
      
      // Apply 25% membership discount to non-membership items if membership is in cart
      if (hasMembership && !item.excludeFromDiscounts) {
        const originalItemTotal = itemTotal;
        itemTotal = itemTotal * 0.75; // 25% discount
      }
    }
    return sum + itemTotal;
  }, 0);

  // Calculate rate adjustments for rental items only
  const rentalItemsBasePrice = cart.reduce((sum, item) => {
    if (item.isGiftCard || item.isMembership) return sum;
    return sum + item.price * item.quantity;
  }, 0);
  
  // Calculate total quantity of rental items
  const totalRentalItemQuantity = cart.reduce((sum, item) => {
    if (item.isGiftCard || item.isMembership) return sum;
    return sum + item.quantity;
  }, 0);
  
  const { totalAdjustment: rentalRateAdjustment, breakdown: rateBreakdown } = calculateRateAdjustments(rentalItemsBasePrice, totalRentalItemQuantity);
  
  // Apply rate adjustment to rental items only
  const cartTotal = cartTotalBeforeRates + rentalRateAdjustment;

  // Calculate last-minute additions total
  const lastMinuteTotal = Object.entries(lastMinuteAdditions).reduce((sum, [itemName, quantity]) => {
    if (quantity === 0) return sum;
    const item = partyEssentials.find(p => p.name === itemName);
    if (item) {
      const isWeekend = calendarDateRange[0] && calendarDateRange[0].getDay() === 0 || calendarDateRange[0]?.getDay() === 6;
      const price = isWeekend ? item.weekendPrice : item.weekdayPrice;
      return sum + (price * quantity * durationMultiplier);
    }
    return sum;
  }, 0);
  
  // Calculate number of non-gift card items for per-item pricing
  const nonGiftCardItemCount = cart.reduce((count, item) => {
    if (!item.isGiftCard) {
      return count + item.quantity;
    }
    return count;
  }, 0);
  
  // Count unique non-gift-card items (for early delivery surcharge - only charge once per item type)
  const uniqueNonGiftCardItemCount = cart.filter(item => !item.isGiftCard).length;
  
  const surfaceAdj = cartSettings.surface ? (surfacePrices[cartSettings.surface] || 0) * nonGiftCardItemCount : 0;
  const timeAdj = cartSettings.deliveryTime ? (timePrices[cartSettings.deliveryTime] || 0) * uniqueNonGiftCardItemCount : 0;
  const pickupFee = cartSettings.duration && pickupTimeFees[cartSettings.duration] ? pickupTimeFees[cartSettings.duration] : 0;
  
  // Calculate promo discount amount
  const calculatePromoDiscount = (): number => {
    if (!appliedPromoCode) return 0;
    
    const baseSubtotal = cart.reduce((sum, item) => {
      if (item.isGiftCard) {
        return sum + getGiftCardCartValue(item) * item.quantity;
      }
      return sum + item.price * item.quantity;
    }, 0);
    
    const totalBeforeTax = baseSubtotal + surfaceAdj + timeAdj + pickupFee + lastMinuteTotal;
    
    if (appliedPromoCode.type === 'percent') {
      return totalBeforeTax * appliedPromoCode.value;
    } else {
      return Math.min(appliedPromoCode.value, totalBeforeTax);
    }
  };
  
  // Gift card redemption functions
  const handleApplyGiftCard = async () => {
    if (!giftCardCode.trim()) return;
    
    setValidatingGiftCard(true);
    setGiftCardError('');
    
    try {
      const result = await validateGiftCard(giftCardCode.trim());
      
      if (!result.valid || !result.balance) {
        setGiftCardError(result.message);
        setValidatingGiftCard(false);
        return;
      }
      
      // Calculate how much of the gift card to apply
      const paymentAmount = parseFloat(paymentType === 'deposit' ? calculateDepositAmount() : calculateTotalAmount());
      const walletApplied = walletAppliedAmount || 0;
      const remainingAmount = Math.max(0, paymentAmount - walletApplied);
      const appliedAmount = Math.min(result.balance, remainingAmount);
      
      if (appliedAmount <= 0) {
        setGiftCardError('Order is already fully paid');
        setValidatingGiftCard(false);
        return;
      }
      
      setAppliedGiftCard({
        code: giftCardCode.trim(),
        balance: result.balance,
        appliedAmount: appliedAmount
      });
      
      setGiftCardCode('');
      setValidatingGiftCard(false);
      
      notifications.show({
        title: '🎁 Gift Card Applied!',
        message: `$${appliedAmount.toFixed(2)} from your gift card will be used for this order`,
        color: 'green',
      });
    } catch (error) {
      console.error('Error applying gift card:', error);
      setGiftCardError('Error validating gift card');
      setValidatingGiftCard(false);
    }
  };
  
  const handleRemoveGiftCard = () => {
    setAppliedGiftCard(null);
    setGiftCardError('');
    
    notifications.show({
      title: 'Gift Card Removed',
      message: 'The gift card has been removed from your order',
      color: 'blue',
    });
  };
  
  // Helper function to track discount usage in RTDB and Firestore
  const trackDiscountUsage = async (discountInfo: { type: string; code?: string; id?: string; amount: number; description?: string }) => {
    if (!user) return;
    
    try {
      const database = getDatabase();
      
      // Determine discount ID and code
      let discountId = discountInfo.id || discountInfo.type;
      let discountCode = discountInfo.code || discountInfo.type;
      
      // Create entry in RTDB: userDiscountUsage/{userID}/{discountId}
      const usageRef = ref(database, `userDiscountUsage/${user.uid}/${discountId}`);
      await set(usageRef, {
        discountId: discountId,
        discountCode: discountCode,
        discountType: discountInfo.type,
        discountAmount: discountInfo.amount,
        description: discountInfo.description || '',
        used: true,
        usedAt: new Date().toISOString(),
        userEmail: user.email || ''
      });
      
      console.log(`✅ Discount usage tracked in RTDB: ${discountCode}`);
      
      // Add to Firestore usedDiscounts array
      const userDocRef = doc(firestore, "users", user.uid);
      await updateDoc(userDocRef, {
        usedDiscounts: arrayUnion(discountId)
      });
      
      console.log(`✅ Discount added to Firestore usedDiscounts: ${discountId}`);
      
    } catch (error) {
      console.error('❌ Error tracking discount usage:', error);
      // Don't fail the payment if tracking fails
    }
  };
  
  // Helper function to track gift card usage in gift card transaction history
  const trackGiftCardUsage = async (giftCardCode: string, amountUsed: number, orderID: string) => {
    if (!user) return;
    
    try {
      const database = getDatabase();
      const giftCardRef = ref(database, `giftCards/${giftCardCode}`);
      const snapshot = await get(giftCardRef);
      
      if (!snapshot.exists()) {
        console.error('Gift card not found:', giftCardCode);
        return;
      }
      
      const giftCard = snapshot.val();
      const newBalance = Math.max(0, giftCard.currentBalance - amountUsed);
      const isNowEmpty = newBalance <= 0;
      
      // Add transaction to transaction history
      const newTransaction = {
        type: 'order',
        amount: amountUsed,
        date: new Date().toISOString(),
        description: `Used for order ${orderID}`
      };
      
      // Add usage to usage history
      const newUsage = {
        type: 'order',
        amount: amountUsed,
        date: new Date().toISOString(),
        orderID: orderID,
        description: `Applied to checkout order ${orderID}`
      };
      
      const updatedGiftCard = {
        ...giftCard,
        currentBalance: newBalance,
        status: isNowEmpty ? 'empty' : 'active',
        transactionHistory: [...(giftCard.transactionHistory || []), newTransaction],
        usageHistory: [...(giftCard.usageHistory || []), newUsage],
        ...(isNowEmpty && { emptyDate: new Date().toISOString() }),
        lastUpdated: new Date().toISOString()
      };
      
      await set(giftCardRef, updatedGiftCard);
      console.log(`✅ Gift card usage tracked: ${giftCardCode} - $${amountUsed.toFixed(2)}`);
      
    } catch (error) {
      console.error('❌ Error tracking gift card usage:', error);
      // Don't fail the payment if tracking fails
    }
  };
  
  const subtotalBeforeDiscount = cartTotal + lastMinuteTotal + surfaceAdj + timeAdj + pickupFee;
  
  // Apply either discount OR promo code (not both)
  const regularDiscountAmount = discountCalculation?.discountAmount || 0;
  const promoDiscountAmount = calculatePromoDiscount();
  const discountAmount = appliedPromoCode ? promoDiscountAmount : regularDiscountAmount;
  
  const subtotal = Math.max(0, subtotalBeforeDiscount - discountAmount);
  
  // Calculate sales tax only on non-gift-card items (gift cards are not taxable)
  const giftCardSubtotal = cart.reduce((sum, item) => {
    if (item.isGiftCard) {
      return sum + getGiftCardCartValue(item) * item.quantity;
    }
    return sum;
  }, 0);
  const taxableSubtotal = Math.max(0, subtotal - giftCardSubtotal);
  // Only calculate sales tax for new bookings, not when resuming a deposited booking (tax was already paid)
  const salesTax = originalBookingTotal !== null ? 0 : taxableSubtotal * 0.08; // 8% sales tax on taxable items only
  const totalBeforeDeposit = subtotal + salesTax + deliveryCost + tipAmount;
  // If completing a deposited booking, use the original total to avoid double-taxing
  const total = originalBookingTotal !== null 
    ? Math.max(0, originalBookingTotal - (actualAmountPaid || 0)) 
    : Math.max(0, totalBeforeDeposit - (actualAmountPaid || 0)); // Subtract deposit already paid
  
  // Update applied gift card amount when payment changes or cart updates
  useEffect(() => {
    if (appliedGiftCard) {
      const paymentAmount = parseFloat(paymentType === 'deposit' ? calculateDepositAmount() : calculateTotalAmount());
      const walletApplied = walletAppliedAmount || 0;
      const remainingAmount = Math.max(0, paymentAmount - walletApplied);
      const newAppliedAmount = Math.min(appliedGiftCard.balance, remainingAmount);
      
      if (newAppliedAmount !== appliedGiftCard.appliedAmount && newAppliedAmount >= 0) {
        setAppliedGiftCard({
          ...appliedGiftCard,
          appliedAmount: newAppliedAmount
        });
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paymentType, walletAppliedAmount, appliedGiftCard?.balance, total]);

  // Load inflateables data function (similar to CartSidebar)
  const loadInflateablesData = async (): Promise<any[]> => {
    // Debug log removed
    
    const database = getDatabase();
    const inflateablesRef = ref(database, 'inflateables');
    
    try {
      const snapshot = await get(inflateablesRef);
      if (snapshot.exists()) {
        const data = snapshot.val();
        return Object.values(data);
      } else {
        // Debug log removed
        return [];
      }
    } catch (error) {
      console.error('❌ [DEBUG] Checkout: Error loading inflateables:', error);
      return [];
    }
  };

  // Calculate end date based on duration (similar to CartSidebar)
  const calculateEndDate = (startDate: Date, duration: string): Date => {
    const endDate = new Date(startDate);
    console.log(`🔍 [CALC END DATE] startDate: ${startDate.toISOString()}, duration: "${duration}"`);
    if (duration === "24hours" || duration === "24hours-pickup6" || duration === "24hours-pickup7" || duration === "24hours-pickup8") {
      endDate.setDate(startDate.getDate() + 1);
      console.log(`  ✅ Added 1 day, endDate: ${endDate.toISOString()}`);
    } else if (duration === "48hours") {
      endDate.setDate(startDate.getDate() + 2);
      console.log(`  ✅ Added 2 days, endDate: ${endDate.toISOString()}`);
    } else { // 4hours
      endDate.setHours(startDate.getHours() + 4);
      console.log(`  ✅ Added 4 hours, endDate: ${endDate.toISOString()}`);
    }
    return endDate;
  };

  // Check which durations are available for all items in the cart
  const checkAvailableDurations = async (startDate: Date) => {
    if (!startDate || cart.length === 0) {
      setAvailableDurations(new Set(['4hours', '24hours', '48hours']));
      return;
    }

    // Skip checking for gift cards and memberships only
    const itemsToCheck = cart.filter(item => !isGiftCardProduct(item) && !item.isMembership);
    if (itemsToCheck.length === 0) {
      setAvailableDurations(new Set(['4hours', '24hours', '48hours']));
      return;
    }

    try {
      const inflateablesData = await loadInflateablesData();
      const durations = ['4hours', '24hours', '48hours'];
      const availableDurationsSet = new Set<string>();

      // Check each duration
      for (const duration of durations) {
        const endDate = calculateEndDate(startDate, duration);
        let allItemsAvailable = true;

        // Check availability for each item in cart
        for (const item of itemsToCheck) {
          const inflateable = inflateablesData.find(inf => inf.name === item.name);
          if (!inflateable) continue;

          const totalQuantity = inflateable.quantity || 1;
          const availability = await checkItemAvailability(
            item.name,
            totalQuantity,
            startDate,
            endDate,
            pendingBookingId // Exclude current booking if editing
          );

          // Check if enough quantity is available for this item
          if (availability.availableQuantity < (item.quantity || 1)) {
            allItemsAvailable = false;
            break;
          }
        }

        if (allItemsAvailable) {
          availableDurationsSet.add(duration);
        }
      }

      setAvailableDurations(availableDurationsSet);
    } catch (error) {
      console.error('Error checking duration availability:', error);
      // On error, allow all durations to avoid blocking user
      setAvailableDurations(new Set(['4hours', '24hours', '48hours']));
    }
  };

  // Calculate event start time from event date and delivery time
  const calculateEventStart = (eventDate: Date, deliveryTime: string): Date => {
    const eventStart = new Date(eventDate);
    
    // Parse delivery time (e.g., "8am", "12pm", "3pm")
    const timeStr = deliveryTime.toLowerCase();
    const hour = parseInt(timeStr);
    const isPM = timeStr.includes('pm');
    
    // Convert to 24-hour format
    let hour24 = hour;
    if (isPM && hour !== 12) {
      hour24 = hour + 12;
    } else if (!isPM && hour === 12) {
      hour24 = 0;
    }
    
    eventStart.setHours(hour24, 0, 0, 0);
    return eventStart;
  };

  // Calculate event end time from event start and duration
  const calculateEventEnd = (eventStart: Date, duration: string): Date => {
    const eventEnd = new Date(eventStart);
    
    if (duration === "24hours") {
      eventEnd.setDate(eventStart.getDate() + 1);
    } else if (duration === "24hours-pickup6") {
      // 24 hours with pickup at 6 PM
      eventEnd.setDate(eventStart.getDate() + 1);
      eventEnd.setHours(18, 0, 0, 0); // 6 PM
    } else if (duration === "24hours-pickup7") {
      // 24 hours with pickup at 7 PM
      eventEnd.setDate(eventStart.getDate() + 1);
      eventEnd.setHours(19, 0, 0, 0); // 7 PM
    } else if (duration === "24hours-pickup8") {
      // 24 hours with pickup at 8 PM
      eventEnd.setDate(eventStart.getDate() + 1);
      eventEnd.setHours(20, 0, 0, 0); // 8 PM
    } else if (duration === "48hours") {
      eventEnd.setDate(eventStart.getDate() + 2);
    } else { // 4hours
      eventEnd.setHours(eventStart.getHours() + 4);
    }
    
    return eventEnd;
  };

  // Calculate available quantity for an item considering cart items and last-minute additions
  const getAvailableQuantityForItem = (itemName: string): number => {
    const availability = itemAvailability.get(itemName);
    if (availability === undefined) return 0;

    // Calculate how much is already in cart and last-minute additions
    const cartQuantity = cart
      .filter(item => item.name === itemName)
      .reduce((sum, item) => sum + (item.quantity ?? 1), 0);
    
    const lastMinuteQuantity = lastMinuteAdditions[itemName] || 0;
    const totalAlreadySelected = cartQuantity + lastMinuteQuantity;
    
    const availableToAdd = Math.max(0, availability - totalAlreadySelected);
    
    return availableToAdd;
  };

  // Get raw available quantity for party essentials (doesn't subtract cart or current lastMinute quantity)
  // Used when changing quantity in party essentials step - user sets absolute quantity, not adding more
  const getAvailableQuantityForPartyEssentials = (itemName: string): number => {
    const availability = itemAvailability.get(itemName);
    if (availability === undefined) return 0;
    const inCart = cart.reduce((sum, item) => item.name === itemName ? sum + (item.quantity ?? 1) : sum, 0);
    return Math.max(0, availability - inCart);
  };

  // Generate quantity options based on availability (similar to CartSidebar)
  const getQuantityOptions = (itemName: string): number[] => {
    const maxQuantity = getAvailableQuantityForPartyEssentials(itemName);
    // Hide dropdown if only 1 is available
    if (maxQuantity === 1) {
      return [1];
    }
    const options = Array.from({ length: maxQuantity }, (_, i) => i + 1);
    
    return options;
  };

  // Add item to last-minute additions
  const handleAddLastMinuteItem = (itemName: string, quantity: number) => {
    // Defensive validation - allow 0 for removal
    if (quantity == null || quantity < 0) {
      console.error('❌ Invalid quantity:', quantity, 'for item:', itemName);
      notifications.show({
        title: 'Invalid Quantity',
        message: 'Please select a valid quantity.',
        color: 'red',
      });
      return;
    }
    
    // Validate availability before adding (skip for removal)
    if (quantity > 0) {
      const availableQuantity = getAvailableQuantityForPartyEssentials(itemName);
      
      if (quantity > availableQuantity) {
        notifications.show({
          title: 'Insufficient Availability',
          message: `Only ${availableQuantity} of ${itemName} available for your selected dates.`,
          color: 'red',
        });
        return;
      }
    }
    
    console.log(`✅ ${quantity === 0 ? 'Removing' : 'Adding'} ${itemName}: quantity=${quantity}, price will be calculated as price*${quantity}`);
    
    setLastMinuteAdditions(prev => ({
      ...prev,
      [itemName]: quantity
    }));
    setShowQuantityModal(null);
  };

  // Handle "Add to Order" click with smart logic
  const handleAddToOrderClick = (itemName: string) => {
    const availableQuantity = getAvailableQuantityForItem(itemName);
    
    if (availableQuantity === 0) {
      // Should not happen due to UI disabled state, but extra safety
      notifications.show({
        title: 'Not Available',
        message: `${itemName} is not available for your selected dates.`,
        color: 'red',
      });
      return;
    }
    
    if (availableQuantity === 1) {
      // Only 1 available, add directly without showing popup
      handleAddLastMinuteItem(itemName, 1);
      return;
    }
    
    // Multiple available, show quantity selection modal
    
    // Set dropdown to current quantity if item is already added, otherwise default to 1
    const currentQuantity = lastMinuteAdditions[itemName] || 1;
    setSelectedQuantity(currentQuantity);
    setShowQuantityModal(itemName);
  };

  // Handle quantity submission from dropdown modal
  const handleQuantitySubmit = () => {
    if (showQuantityModal) {
      handleAddLastMinuteItem(showQuantityModal, selectedQuantity);
    }
  };

  // Carousel navigation functions
  const scrollCarousel = (direction: 'left' | 'right') => {
    if (!carouselRef.current) return;
    
    const scrollAmount = 300; // Adjust based on your item width
    const newPosition = direction === 'left' 
      ? carouselRef.current.scrollLeft - scrollAmount
      : carouselRef.current.scrollLeft + scrollAmount;
    
    carouselRef.current.scrollTo({
      left: newPosition,
      behavior: 'smooth'
    });
  };

  const updateCarouselScrollPosition = () => {
    if (carouselRef.current) {
      setCarouselScrollPosition(carouselRef.current.scrollLeft);
    }
  };

  const canScrollLeft = () => {
    return carouselScrollPosition > 0;
  };

  const canScrollRight = () => {
    if (!carouselRef.current) return false;
    const maxScroll = carouselRef.current.scrollWidth - carouselRef.current.clientWidth;
    return carouselScrollPosition < maxScroll - 10; // -10 for small buffer
  };

  // Promo code functions
  const handleApplyPromoCode = async () => {
    if (!promoCode.trim()) return;
    
    // Check if user has already selected a homepage discount
    if (discountCalculation?.hasValidDiscount && discountCalculation?.appliedDiscount) {
      setPromoCodeError('You already have a discount applied from the homepage. Remove it to use a promo code.');
      return;
    }
    
    setCheckingPromoCode(true);
    setPromoCodeError('');
    
    try {
      const database = getDatabase();
      const dbRef = ref(database, `dashboardInformation/discounts`);
      const snapshot = await get(dbRef);
      
      if (!snapshot.exists()) {
        setPromoCodeError('Invalid promo code');
        setCheckingPromoCode(false);
        return;
      }
      
      const discounts = snapshot.val();
      const discountEntry = Object.entries(discounts).find(
        ([key, d]: [string, any]) => d.code?.toUpperCase() === promoCode.toUpperCase()
      );
      
      if (!discountEntry) {
        setPromoCodeError('Invalid promo code');
        setCheckingPromoCode(false);
        return;
      }
      
      const [discountId, discount] = discountEntry as [string, any];
      
      // Check if user has already used this promo code in Firestore
      if (user) {
        const userDocRef = doc(firestore, "users", user.uid);
        const userDoc = await getDoc(userDocRef);
        const userData = userDoc.data();
        const usedDiscounts = userData?.usedDiscounts || [];
        
        if (usedDiscounts.includes(discountId)) {
          setPromoCodeError('You have already used this promo code');
          setCheckingPromoCode(false);
          return;
        }
      }
      
      // Check expiration date
      if (discount.endDate) {
        const endDate = new Date(discount.endDate);
        const now = new Date();
        if (now > endDate) {
          setPromoCodeError('This promo code has expired');
          setCheckingPromoCode(false);
          return;
        }
      }
      
      // Check requirements (new validation)
      if (discount.requirement && discount.requirementType) {
        if (discount.requirementType === 'minimumCartValue') {
          const minimumRequired = typeof discount.requirement === 'number' ? discount.requirement : 0;
          const currentCartTotal = cartTotal + lastMinuteTotal; // Base cart total before adjustments
          
          if (currentCartTotal < minimumRequired) {
            setPromoCodeError(`Your order must have at least $${minimumRequired.toFixed(2)} in your cart`);
            setCheckingPromoCode(false);
            return;
          }
        } else if (discount.requirementType === 'containsProducts') {
          const requiredProducts = Array.isArray(discount.requirement) ? discount.requirement : [];
          const cartProductNames = cart.map(item => item.name.toLowerCase());
          const lastMinuteProductNames = Object.keys(lastMinuteAdditions).map(name => name.toLowerCase());
          const allProductNames = [...cartProductNames, ...lastMinuteProductNames];
          
          const missingProducts = requiredProducts.filter(
            (product: string) => !allProductNames.includes(product.toLowerCase())
          );
          
          if (missingProducts.length > 0) {
            const productList = missingProducts.length === 1 
              ? missingProducts[0]
              : missingProducts.join(', ');
            setPromoCodeError(`This promotion requires that ${productList} be included in your order`);
            setCheckingPromoCode(false);
            return;
          }
        }
      }
      
      // Apply the promo code with ID for tracking
      setAppliedPromoCode({
        id: discountId,
        code: discount.code,
        description: discount.description || '',
        value: discount.value || 0,
        type: discount.type || 'static'
      });
      
      setPromoCode('');
      setCheckingPromoCode(false);
      
      notifications.show({
        title: 'Promo Code Applied!',
        message: `${discount.code} has been applied to your order`,
        color: 'green',
      });
    } catch (error) {
      console.error('Error checking promo code:', error);
      setPromoCodeError('Error validating promo code');
      setCheckingPromoCode(false);
    }
  };

  const handleRemovePromoCode = () => {
    setAppliedPromoCode(null);
    setPromoCode('');
    setPromoCodeError('');
    
    notifications.show({
      title: 'Promo Code Removed',
      message: 'The promo code has been removed from your order',
      color: 'blue',
    });
  };

  // Signature handling functions
  const handleSignatureClick = () => {
    // Auto-populate with user's full name if available
    if (!typedSignature.trim() && userProfile?.firstName && userProfile?.lastName) {
      const fullName = `${userProfile.firstName} ${userProfile.lastName}`;
      setTypedSignature(fullName);
    }
  };

  const clearSignature = () => {
    setTypedSignature("");
  };

  // Calculate total payment amount
  const calculateTotalAmount = () => {
    // Use the comprehensive total calculation that's already implemented above
    const result = total.toFixed(2);
    
    return result;
  };

  // Calculate gift card total (always paid in full)
  const calculateGiftCardTotal = () => {
    return cart.reduce((sum, item) => {
      if (item.isGiftCard) {
        return sum + getGiftCardCartValue(item) * item.quantity;
      }
      return sum;
    }, 0);
  };

  // Calculate inflatable total (eligible for deposit)
  const calculateInflatableTotal = () => {
    const inflatableCartTotal = cart.reduce((sum, item) => {
      if (!item.isGiftCard) {
        return sum + item.price * item.quantity * durationMultiplier;
      }
      return sum;
    }, 0);
    
    // Add last-minute additions, surface/time adjustments, delivery cost, and tip for inflatables
    const adjustments = lastMinuteTotal + surfaceAdj + timeAdj + deliveryCost + tipAmount;
    return inflatableCartTotal + adjustments;
  };

  // Calculate 50% deposit amount (only for inflatables)
  const calculateDepositAmount = () => {
    // Calculate gift card portion (no tax on gift cards)
    const giftCardTotal = calculateGiftCardTotal();
    
    // Get the full total amount
    const fullTotal = parseFloat(calculateTotalAmount());
    
    // Remaining after gift cards (this is what we split 50/50)
    const remainingAmount = fullTotal - giftCardTotal;
    
    // Deposit = full gift card amount + 50% of remaining
    const result = (giftCardTotal + (remainingAmount * 0.5)).toFixed(2);
    
    return result;
  };

  // Calculate the actual amount paid based on payment type
  const calculateActualAmountPaid = () => {
    // If we have the actual amount paid from the payment success, use that
    if (actualAmountPaid !== null) {
      return actualAmountPaid.toFixed(2);
    }
    
    // Fallback to calculated amounts if actual amount not yet available
    const depositAmount = calculateDepositAmount();
    const totalAmount = calculateTotalAmount();
    
    const result = paymentType === 'deposit' ? depositAmount : totalAmount;
    
    return result;
  };

  // Check if deposit option should be available
  const hasInflatables = () => {
    return cart.some(item => !item.isGiftCard && !item.isMembership);
  };

  // Calculate remaining balance after deposit
  const calculateRemainingBalance = () => {
    // Calculate gift card portion (no tax on gift cards)
    const giftCardTotal = calculateGiftCardTotal();
    
    // Get the full total amount
    const fullTotal = parseFloat(calculateTotalAmount());
    
    // Remaining after gift cards (this is what we split 50/50)
    const remainingAmount = fullTotal - giftCardTotal;
    
    // Remaining balance = 50% of the remaining amount
    return (remainingAmount * 0.5).toFixed(2);
  };

  // Helper function to update all items with capture IDs based on payment method
  const updateItemCaptureIds = (booking: BookingData, captureId: string | null, useWallet: boolean): BookingData => {
    const updatedBooking = { ...booking };
    
    if (!updatedBooking.orderDetails.items) return updatedBooking;
    
    updatedBooking.orderDetails.items = updatedBooking.orderDetails.items.map(item => {
      const itemCaptureIds = item.captureIds || [];
      
      // Build the capture IDs to add
      const newCaptureIds: string[] = [];
      
      // Add wallet if wallet was used
      if (useWallet && !itemCaptureIds.includes('wallet')) {
        newCaptureIds.push('wallet');
      }
      
      // Add PayPal capture ID if it exists
      if (captureId && !itemCaptureIds.includes(captureId)) {
        newCaptureIds.push(captureId);
      }
      
      return {
        ...item,
        captureIds: [...itemCaptureIds, ...newCaptureIds]
      };
    });
    
    return updatedBooking;
  };

  // Calculate how much wallet balance can be applied
  const calculateWalletApplicableAmount = () => {
    if (!userWallet || !useWalletFirst) return 0;
    
    let paymentAmount = parseFloat(paymentType === 'deposit' ? calculateDepositAmount() : calculateTotalAmount());
    
    // Note: deposit already paid is already subtracted in calculateTotalAmount()
    // so we don't need to subtract it again here
    
    return Math.min(userWallet.balance, paymentAmount);
  };

  // Calculate the amount that needs to be paid via PayPal after wallet and gift card application
  const calculatePayPalAmount = () => {
    const strategy = getDeferredBookingStrategy();
    
    let totalPayment;
    if (strategy.strategy === 'partial') {
      // For partial processing, only charge for gift cards and memberships (they're always paid in full)
      totalPayment = calculatePaymentAmountForStrategy();
    } else {
      // For normal/deferred processing, use standard payment logic
      totalPayment = parseFloat(paymentType === 'deposit' ? calculateDepositAmount() : calculateTotalAmount());
    }
    
    // Note: deposit already paid is already subtracted in calculateTotalAmount()
    // so we don't need to subtract it again here
    
    const walletApplied = calculateWalletApplicableAmount();
    const giftCardApplied = appliedGiftCard?.appliedAmount || 0;
    return Math.max(0, totalPayment - walletApplied - giftCardApplied);
  };

  // Smart deferred booking logic - analyze cart composition
  const analyzeCartComposition = () => {
    const giftCardItems = cart.filter(item => item.isGiftCard);
    const membershipItems = cart.filter(item => item.isMembership);
    const rentalItems = cart.filter(item => !item.isGiftCard && !item.isMembership);

    return {
      hasGiftCards: giftCardItems.length > 0,
      hasMemberships: membershipItems.length > 0,
      hasRentals: rentalItems.length > 0,
      giftCardItems,
      membershipItems,
      rentalItems,
      isOnlyGiftCardsAndMemberships: rentalItems.length === 0,
      isMixedCart: (giftCardItems.length > 0 || membershipItems.length > 0) && rentalItems.length > 0
    };
  };

  // Calculate totals for partial processing
  const calculatePartialTotals = () => {
    const { giftCardItems, membershipItems, rentalItems } = analyzeCartComposition();
    
    const giftCardTotal = giftCardItems.reduce((sum, item) => {
      return sum + getGiftCardCartValue(item) * item.quantity;
    }, 0);

    const membershipTotal = membershipItems.reduce((sum, item) => {
      return sum + item.price * item.quantity;
    }, 0);

    // For rental items, include duration multiplier and wet surcharges
    const durationMultiplier = cartSettings.duration ? durationMultipliers[cartSettings.duration] || 1.0 : 1.0;
    const rentalTotal = rentalItems.reduce((sum, item) => {
      let itemTotal = item.price * item.quantity * durationMultiplier;
      
      // Add wet surcharge if applicable (same logic as main calculation)
      const cartIndex = cart.findIndex(cartItem => cartItem.id === item.id);
      if (item.wetDry === "Wet/Dry" && cartSettings.wetDrySelections?.[cartIndex] === "Wet") {
        itemTotal += 50 * item.quantity;
      }
      
      return sum + itemTotal;
    }, 0);

    return {
      giftCardTotal,
      membershipTotal,
      rentalTotal,
      processableTotal: giftCardTotal + membershipTotal,
      totalWithRentals: giftCardTotal + membershipTotal + rentalTotal
    };
  };

  // Determine if booking should be processed normally, deferred, or partially processed
  const getDeferredBookingStrategy = () => {
    const composition = analyzeCartComposition();
    const eventDate = calendarDateRange[0];
    const isWithinTwoDays = eventDate && shouldDeferBooking(eventDate.toISOString());

    // Scenario 1: Only gift cards and/or memberships - always process normally
    if (composition.isOnlyGiftCardsAndMemberships) {
      return {
        strategy: 'normal',
        reason: 'Gift cards and memberships do not require manual confirmation'
      };
    }

    // Scenario 2: Mixed cart within two days - partial processing
    if (composition.isMixedCart && isWithinTwoDays) {
      return {
        strategy: 'partial',
        reason: 'Process gift cards/memberships immediately, defer rental items due to same-day booking rules',
        ...calculatePartialTotals()
      };
    }

    // Scenario 3: Only rental items within two days - full deferral
    if (composition.hasRentals && !composition.hasGiftCards && !composition.hasMemberships && isWithinTwoDays) {
      return {
        strategy: 'deferred',
        reason: 'Rental items require manual confirmation for same-day bookings'
      };
    }

    // Default: Normal processing
    return {
      strategy: 'normal',
      reason: 'Standard booking flow'
    };
  };

  // Calculate payment amount considering partial processing
  const calculatePaymentAmountForStrategy = () => {
    const strategy = getDeferredBookingStrategy();
    
    if (strategy.strategy === 'partial') {
      // For partial processing, only charge for gift cards and memberships
      const partialTotals = calculatePartialTotals();
      return partialTotals.processableTotal;
    } else {
      // For normal/deferred processing, use standard total
      return parseFloat(calculateTotalAmount());
    }
  };

  // Update wallet applied amount when toggle changes
  useEffect(() => {
    setWalletAppliedAmount(calculateWalletApplicableAmount());
  }, [useWalletFirst, paymentType, userWallet?.balance, total]);


  // Schedule automated emails after successful payment
  const scheduleAutomatedEmails = async (bookingData: any) => {
    if (!user || !user.email) return;

    const pickupTime = getEmailPickupTime();

    const commonBookingData = {
      bookingID: bookingData.orderID,
      customerEmail: user.email,
      customerName: user.displayName || userProfile?.firstName || 'Customer',
      eventDate: calendarDateRange[0]?.toISOString() || new Date().toISOString(),
      bookingDetails: {
        address: deliveryAddress,
        setupTime: cartSettings.deliveryTime || 'TBD',
        pickupTime,
        items: cart.filter(item => !item.isGiftCard).map(item => ({
          name: item.name,
          quantity: item.quantity || 1,
          price: item.price
        }))
      }
    };

    try {
      // Schedule deposit reminder if this was a deposit payment
      if (paymentType === 'deposit') {
        await scheduleDepositReminderEmail({
          ...commonBookingData,
          remainingAmount: bookingData.remainingBalance || 0
        });
        // Debug log removed
      }

      // Schedule event confirmation (2 days before)
      await scheduleEventConfirmationEmail(commonBookingData);
      // Debug log removed

      // Schedule post-event thank you (1 day after)
      await schedulePostEventThanksEmail(commonBookingData);
      // Debug log removed

      // Schedule rebooking reminder (9 months after)
      await scheduleRebookingReminderEmail(commonBookingData);
      // Debug log removed

    } catch (error) {
      console.error('Failed to schedule automated emails:', error);
    }
  };

  const getEmailPickupTime = (): string => {
    if (!calendarDateRange[0] || !cartSettings.deliveryTime || !cartSettings.duration) {
      return 'TBD';
    }

    const eventStart = calculateEventStart(calendarDateRange[0], cartSettings.deliveryTime);
    const eventEnd = calculateEventEnd(eventStart, cartSettings.duration);
    return eventEnd.toLocaleTimeString('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      hour12: true
    });
  };

  const markBookingConfirmationEmailSent = async (bookingId: string) => {
    if (!bookingId) {
      return;
    }

    try {
      const database = getDatabase();
      const now = Date.now();
      await Promise.all([
        set(ref(database, `bookings/${bookingId}/emails/eventConfirmation`), true),
        set(ref(database, `bookings/${bookingId}/emails/eventConfirmationSentAt`), now),
        set(ref(database, `bookings/${bookingId}/emailStatusUpdatedAt`), now)
      ]);
      console.log(`Marked checkout booking confirmation email flag true for ${bookingId}`);
    } catch (error) {
      console.error(`Failed to mark booking confirmation email flag for ${bookingId}:`, error);
    }
  };

  const sendCreatedGiftCardEmail = async (
    giftCardCode: string,
    giftCardValue: number,
    recipientEmail: string,
    options: { recipientName?: string; personalMessage?: string; isPromotional?: boolean } = {}
  ) => {
    if (!recipientEmail) {
      console.error('Gift card email skipped: missing recipient email', { giftCardCode });
      return;
    }

    try {
      const result = await sendGiftCardEmail({
        recipientEmail,
        recipientName: options.recipientName || user?.displayName || userProfile?.firstName || 'Customer',
        giftCardCode,
        giftCardBalance: giftCardValue,
        expirationDate: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toLocaleDateString(),
        personalMessage: options.personalMessage,
        isPromotional: options.isPromotional,
        giftedTo: options.isPromotional ? recipientEmail : undefined
      });

      if (!result?.success) {
        console.error('Gift card email failed:', result);
      }
    } catch (emailError) {
      console.error('Error sending gift card email:', emailError);
    }
  };

  // Check if current booking is within the next 2 days (using calendar dates)
  const isCurrentBookingWithinTwoDays = () => {
    if (!calendarDateRange || !calendarDateRange[0]) {
      return false;
    }
    
    const eventDateString = calendarDateRange[0].toLocaleDateString();
    return isBookingWithinTwoDays(eventDateString);
  };

  // Contract completion handler - called by ContractSigning component
  const onContractComplete = (orderID: string, contractID: string) => {
    setPendingBookingId(orderID);
    
    // Use flushSync to ensure state update completes before navigation
    flushSync(() => {
      setContractSigned(true);
    });
    
    // Navigate to payment step
    setCurrentStep('payment');
    setVisitedSteps(prev => new Set([...prev, 'payment']));
    
    // Scroll to top of page (Safari/iOS compatible)
    // Try smooth scroll first
    window.scrollTo({ top: 0, behavior: 'smooth' });
    
    // Safari/iOS fallback - force scroll to top after a brief delay
    setTimeout(() => {
      window.scrollTo(0, 0);
      document.documentElement.scrollTop = 0;
      document.body.scrollTop = 0; // For older browsers
    }, 100);
    
    // Debug log removed
  };

  // Status change handler - called by ContractSigning component
  const handleContractStatusChange = (requiresPhoneCall: boolean) => {
    setRequiresPhoneCall(requiresPhoneCall);
  };

  // PayPal payment handlers
  const buildAuthorizationHoldReleaseAfter = (booking: BookingData): { eventEnd?: string; releaseAfter?: string } => {
    const eventEnd = (booking.orderDetails as any)?.eventEnd;
    if (!eventEnd) {
      return {};
    }

    const eventEndDate = new Date(eventEnd);
    if (Number.isNaN(eventEndDate.getTime())) {
      return {};
    }

    const releaseDate = new Date(eventEndDate.getTime() + 24 * 60 * 60 * 1000);
    return {
      eventEnd: eventEndDate.toISOString(),
      releaseAfter: releaseDate.toISOString()
    };
  };

  const shouldRequireAuthorizationHold = (booking: BookingData): boolean =>
    Boolean((booking.orderDetails as any)?.eventEnd) &&
    !booking.orderDetails?.items?.every((item: any) => item.isGiftCard || item.isMembership);

  const shouldRequirePrePaymentAuthorizationHold = (): boolean =>
    Boolean(pendingBookingId) &&
    cart.some((item: any) => !item.isGiftCard && !item.isMembership);

  const beginAuthorizationHoldStep = (booking: BookingData) => {
    if (shouldRequireAuthorizationHold(booking)) {
      setAuthorizationHoldRequired(true);
      setAuthorizationHoldCompleted(false);
      setAuthorizationHoldError(null);
    } else {
      setAuthorizationHoldRequired(false);
      setAuthorizationHoldCompleted(true);
    }
  };

  const createPayPalAuthorizationOrder = async () => {
    if (!pendingBookingId) {
      throw new Error('Booking ID is required before placing authorization hold');
    }

    try {
      const { app } = await import('../components/FirebaseConfig');
      const { getFunctions, httpsCallable } = await import('firebase/functions');
      const functions = getFunctions(app);
      const createAuthorizationOrderFn = httpsCallable(functions, 'createPayPalBuyerAuthorizationOrder');
      const result = await createAuthorizationOrderFn({
        orderId: pendingBookingId,
        amount: 50,
        currency: 'USD',
        description: `JumpCSRA refundable damage hold for booking ${pendingBookingId}`
      });
      const responseData = result.data as any;

      if (!responseData.success || !responseData.orderId) {
        throw new Error('Failed to create PayPal authorization order');
      }

      return responseData.orderId;
    } catch (error) {
      console.error('Error creating PayPal authorization order:', error);
      throw error;
    }
  };

  const saveApprovedAuthorizationHold = async (
    booking: BookingData,
    authorizationOrderId: string,
    authorizationDetails: any
  ) => {
    const { eventEnd, releaseAfter } = buildAuthorizationHoldReleaseAfter(booking);

    if (!eventEnd || !releaseAfter) {
      throw new Error('Booking event end time is required before placing authorization hold');
    }

    const authorization =
      authorizationDetails?.purchase_units?.[0]?.payments?.authorizations?.[0];

    if (!authorization?.id) {
      throw new Error('PayPal did not return an authorization ID');
    }

    const authorizationHold = {
      amount: Number(authorization.amount?.value || 50),
      currency: authorization.amount?.currency_code || 'USD',
      status: 'AUTHORIZED' as const,
      paypalOrderId: authorizationOrderId,
      authorizationId: authorization.id,
      createdAt: authorization.create_time || new Date().toISOString(),
      releaseAfter,
      eventEnd,
      ...(authorization.expiration_time ? { expirationTime: authorization.expiration_time } : {}),
      ...(booking.paymentDetails?.paypalOrderId ? { sourcePaymentOrderId: booking.paymentDetails.paypalOrderId } : {})
    };

    const updatedBooking = {
      ...booking,
      paymentDetails: {
        ...booking.paymentDetails,
        authorizationHold
      },
      updatedAt: new Date().toISOString()
    };

    const success = await saveBookingData(updatedBooking);
    if (!success) {
      throw new Error('Failed to save authorization hold to booking');
    }

    return authorizationHold;
  };

  const createPayPalOrder = async (data: any, actions: any) => {
    // Calculate PayPal amount (total payment minus wallet application)
    const payPalAmount = calculatePayPalAmount();
    
    // Skip PayPal if fully covered by wallet
    if (payPalAmount <= 0) {
      throw new Error("Order is fully covered by wallet balance");
    }

    const strategy = getDeferredBookingStrategy();
    
    // Build product names list for description
    const productNames = cart
      .filter(item => !item.isGiftCard) // Exclude gift cards from product list
      .map(item => item.name)
      .join(', ');
    
    let baseDescription;
    if (strategy.strategy === 'partial') {
      const composition = analyzeCartComposition();
      const partialProducts = [...composition.giftCardItems, ...composition.membershipItems]
        .map(item => item.name)
        .join(', ');
      baseDescription = `Rental: ${partialProducts || 'Gift Cards/Memberships'}`;
    } else if (productNames) {
      baseDescription = paymentType === 'deposit' 
        ? `Rental (50% Deposit): ${productNames}`
        : `Rental: ${productNames}`;
    } else {
      // Fallback if no product names (e.g., gift cards only)
      baseDescription = paymentType === 'deposit' 
        ? `Jump CSRA Rental - 50% Deposit (${cart.length} item(s))`
        : `Jump CSRA Party Rental - Full Payment (${cart.length} item(s))`;
    }
      
    const description = useWalletFirst 
      ? `${baseDescription} - After Wallet: $${walletAppliedAmount.toFixed(2)}`
      : baseDescription;
    
    // Truncate description if too long (PayPal has a 127 character limit)
    const finalDescription = description.length > 127 
      ? description.substring(0, 124) + '...'
      : description;
    
    // Generate unique invoice ID to avoid duplicates (PayPal requires each transaction to have unique invoice_id)
    const uniqueInvoiceId = pendingBookingId 
      ? `${pendingBookingId}-${paymentType}-${Date.now()}`
      : undefined;

    try {
      // Validate BOGO promotional email before processing payment
      const giftCardsInCart = cart.filter(item => item.isGiftCard);
      if (isBogoGiftCardActive && giftCardsInCart.length > 0 && user) {
        if (!promotionalGiftCardEmail || promotionalGiftCardEmail.trim() === '') {
          throw new Error("Please enter a recipient email address for the promotional gift card");
        }
        if (promotionalGiftCardEmail.toLowerCase() === user.email?.toLowerCase()) {
          throw new Error("Promotional gift card must be sent to a different email address");
        }
      }

      console.log('🏦 Creating PayPal order via Cloud Function:', {
        amount: payPalAmount.toFixed(2),
        saveCard: saveCardInfo,
        orderId: pendingBookingId,
        customerId: paypalCustomerId || 'None (first-time)'
      });

      // Get Firebase app and functions
      const { app } = await import('../components/FirebaseConfig');
      const { getFunctions, httpsCallable } = await import('firebase/functions');
      const functions = getFunctions(app);

      // Call server-side order creation with cached customer ID
      const createOrderFn = httpsCallable(functions, 'createPayPalVaultOrder');
      const result = await createOrderFn({
        amount: payPalAmount.toFixed(2),
        currency: 'USD',
        saveCard: saveCardInfo,
        customerId: paypalCustomerId, // Use cached value
        orderId: pendingBookingId
      });

      const responseData = result.data as any;
      
      if (!responseData.success || !responseData.orderId) {
        throw new Error('Failed to create order');
      }

      console.log('✅ Order created successfully:', responseData.orderId);
      return responseData.orderId;

    } catch (error) {
      console.error('❌ Error creating PayPal order:', error);
      throw error;
    }
  };

  // Handle wallet-only payment (no PayPal required)
  const onWalletOnlyPayment = async () => {
    setProcessingPayment(true);
    
    try {
      // Validate BOGO promotional email before processing payment
      const giftCardsInCart = cart.filter(item => item.isGiftCard);
      if (isBogoGiftCardActive && giftCardsInCart.length > 0 && user) {
        if (!promotionalGiftCardEmail || promotionalGiftCardEmail.trim() === '') {
          throw new Error("Please enter a recipient email address for the promotional gift card");
        }
        if (promotionalGiftCardEmail.toLowerCase() === user.email?.toLowerCase()) {
          throw new Error("Promotional gift card must be sent to a different email address");
        }
      }
      
      if (!user || !userWallet || walletAppliedAmount <= 0) {
        throw new Error("Invalid wallet payment conditions");
      }

      // Process wallet transaction
      const walletTransactionSuccess = await addWalletTransaction(user.uid, {
        amount: -walletAppliedAmount,
        type: 'withdrawal',
        description: `Order payment - ${cart.length} item(s) (Wallet Only)`,
        orderID: pendingBookingId || `wallet-${Date.now()}`
      });

      if (!walletTransactionSuccess) {
        throw new Error("Failed to process wallet transaction");
      }

      // Refresh wallet data
      const updatedWallet = await getUserWallet(user.uid);
      setUserWallet(updatedWallet);

      if (pendingBookingId) {
        // Load existing booking
        const existingBooking = await loadBookingData(pendingBookingId);
        if (existingBooking) {
          // Calculate correct totalAmount by removing old tip and adding current tip
          const oldTip = existingBooking.paymentDetails.tip || 0;
          const baseTotalAmount = existingBooking.orderDetails.totalAmount - oldTip;
          const totalAmount = paymentBooking === pendingBookingId ? existingBooking.paymentDetails.totalAmount : baseTotalAmount + tipAmount;
          
          // Check if this is completing a deposited booking
          const isCompletingDeposit = existingBooking.status === 'deposited' || paymentBooking === pendingBookingId;
          const previousPayment = existingBooking.paymentDetails;
          const previousDepositAmount = Math.max(0, previousPayment.totalPaid ??
            (paymentBooking === pendingBookingId && previousPayment.remainingBalance != null
              ? previousPayment.totalAmount - previousPayment.remainingBalance
              : previousPayment.depositAmount || 0));
          
          // Determine deposit amount - add to existing if completing a deposit
          const depositAmount = isCompletingDeposit 
            ? previousDepositAmount + walletAppliedAmount 
            : walletAppliedAmount;

          // Update booking status
          const statusUpdated = await updateBookingStatusBasedOnPayment(pendingBookingId, depositAmount, totalAmount);
          
          if (!statusUpdated) {
            console.error('❌ PAYPAL PAYMENT - Failed to update booking status');
            throw new Error('Failed to update booking status after payment');
          }
          
          // Debug log removed
          
          if (!statusUpdated) {
            console.error('❌ WALLET PAYMENT - Failed to update booking status');
            throw new Error('Failed to update booking status after payment');
          }
          
          // Debug log removed
          
          if (statusUpdated) {
            // Update both orderDetails and paymentDetails with correct totalAmount
            existingBooking.orderDetails.totalAmount = totalAmount;
            existingBooking.paymentDetails.totalAmount = totalAmount;
            existingBooking.paymentDetails.depositAmount = depositAmount;
            if (paymentBooking === pendingBookingId) existingBooking.paymentDetails.totalPaid = depositAmount;
            existingBooking.paymentDetails.remainingBalance = totalAmount - depositAmount;
            existingBooking.paymentDetails.tip = tipAmount;
            existingBooking.orderDetails.notes = eventNotes;
            existingBooking.paymentDetails.paymentStatus = 'completed';
            existingBooking.paymentDetails.paymentDate = new Date().toISOString();
            existingBooking.updatedAt = new Date().toISOString();
            
            // Update all items with 'wallet' capture ID
            const bookingWithWalletCapture = updateItemCaptureIds(existingBooking, null, true);
            
            // Add payment to payment history
            if (!bookingWithWalletCapture.paymentDetails.paymentHistory) {
              bookingWithWalletCapture.paymentDetails.paymentHistory = [];
            }
            bookingWithWalletCapture.paymentDetails.paymentHistory.push({
              amount: walletAppliedAmount,
              timestamp: new Date().toISOString(),
              paymentType: isCompletingDeposit ? 'remaining_balance' : (paymentType === 'deposit' ? 'deposit' : 'full'),
              paymentMethod: 'Wallet'
            });
            
            const success = await saveBookingData(bookingWithWalletCapture);
            if (success) {
              setPaymentId(`wallet-${Date.now()}`);
              beginAuthorizationHoldStep(bookingWithWalletCapture);
              setPaymentCompleted(true);
              
              // Track discount usage (homepage discounts OR promo codes) - Wallet payment for existing booking
              if (appliedPromoCode && promoDiscountAmount > 0) {
                try {
                  await trackDiscountUsage({
                    type: 'promoCode',
                    code: appliedPromoCode.code,
                    id: appliedPromoCode.id,
                    amount: promoDiscountAmount,
                    description: appliedPromoCode.description
                  });
                  // Clear promo code after successful use
                  setAppliedPromoCode(null);
                  console.log(`✅ Promo code '${appliedPromoCode.code}' tracked and cleared`);
                } catch (discountError) {
                  console.error('❌ Error tracking promo code usage:', discountError);
                }
              } else if (discountCalculation?.hasValidDiscount && discountCalculation?.appliedDiscount) {
                try {
                  // Track in new system
                  await trackDiscountUsage({
                    type: discountCalculation.appliedDiscount,
                    amount: discountCalculation.discountAmount,
                    description: discountCalculation.appliedDiscount === 'sunday10' ? 'Sunday 10% Off' :
                                discountCalculation.appliedDiscount === 'freeGame' ? 'Free Game' :
                                discountCalculation.appliedDiscount === 'bogoGiftCard' ? 'BOGO Gift Card' : 'Discount'
                  });
                  // Mark in old system for backward compatibility
                  const discountMarked = await markDiscountAsUsed(discountCalculation.appliedDiscount);
                  if (discountMarked) {
                    console.log(`✅ Discount '${discountCalculation.appliedDiscount}' marked as used for user`);
                    clearDiscounts();
                    console.log(`✅ Discount state cleared from localStorage`);
                  } else {
                    console.warn(`⚠️ Failed to mark discount '${discountCalculation.appliedDiscount}' as used`);
                  }
                } catch (discountError) {
                  console.error('❌ Error marking discount as used:', discountError);
                }
              }
              
              // Track gift card usage if applied
              if (appliedGiftCard && appliedGiftCard.appliedAmount > 0) {
                try {
                  await trackGiftCardUsage(appliedGiftCard.code, appliedGiftCard.appliedAmount, pendingBookingId);
                  console.log(`✅ Gift card usage tracked: ${appliedGiftCard.code}`);
                  // Clear applied gift card after successful payment
                  setAppliedGiftCard(null);
                } catch (giftCardError) {
                  console.error('❌ Error tracking gift card usage:', giftCardError);
                }
              }
              
              // Delete pending/deferred bookings with overlapping items
              if (user && bookingWithWalletCapture.orderDetails?.items) {
                const itemNames = bookingWithWalletCapture.orderDetails.items.map(item => item.name);
                await deletePendingBookingsWithOverlappingItems(
                  user.uid,
                  pendingBookingId,
                  itemNames
                );
              }
              
              // Handle gift card creation
              const giftCardsInCart = cart.filter(item => item.isGiftCard);
              // Debug log removed));
              // Debug log removed
              
              if (giftCardsInCart.length > 0) {
                // Debug log removed
                for (const giftCardItem of giftCardsInCart) {
                  // Debug log removed
                  for (let i = 0; i < giftCardItem.quantity; i++) {
                    const giftCardCode = await generateUniqueGiftCardCode();
                    const giftCardValue = getGiftCardCartValue(giftCardItem);
                    
                    // Debug log removed
                    
                    const success = await createGiftCardInDatabase(
                      giftCardCode,
                      giftCardValue,
                      user.uid,
                      user.email || '',
                      user.displayName || '',
                      false
                    );
                    
                    if (success) {
                      // Debug log removed
                      // Track generated gift card for display
                      setGeneratedGiftCards(prev => [...prev, {
                        code: giftCardCode,
                        value: giftCardValue,
                        isPromotional: false
                      }]);
                      await sendCreatedGiftCardEmail(giftCardCode, giftCardValue, user.email || '', {
                        recipientName: user.displayName || userProfile?.firstName || 'Customer'
                      });
                    } else {
                      console.error(`❌ WALLET PAYMENT - Failed to create gift card: ${giftCardCode}`);
                    }
                  }
                }
              } else {
                // Debug log removed
              }

              // Create promotional gift card for GOGO discount if applicable (wallet payment)
              if (isBogoGiftCardActive && giftCardsInCart.length > 0 && user) {
                try {
                  // Debug log removed
                  
                  // Find the highest value gift card in the cart
                  let highestValue = 0;
                  for (const giftCardItem of giftCardsInCart) {
                    const value = getGiftCardCartValue(giftCardItem);
                    if (value > highestValue) {
                      highestValue = value;
                    }
                  }
                  
                  // Debug log removed
                  
                  highestValue = bogoFreeGiftCardValue || highestValue;
                  const promoGiftCardCode = await generateUniqueGiftCardCode();
                  const recipientEmail = promotionalGiftCardEmail || user.email || '';
                  
                  const success = await createGiftCardInDatabase(
                    promoGiftCardCode,
                    highestValue,
                    user.uid,
                    user.email || '',
                    user.displayName || '',
                    true, // isGift = true for promotional cards
                    recipientEmail, // giftedTo parameter
                    user.uid // restrictedForUserId - prevent purchaser from redeeming
                  );
                  
                  if (success) {
                    // Debug log removed
                    // Track promotional gift card for display
                    setGeneratedGiftCards(prev => [...prev, {
                      code: promoGiftCardCode,
                      value: highestValue,
                      isPromotional: true
                    }]);
                    
                    // Send separate gift card email for promotional gift card
                    try {
                      const giftCardEmailData = {
                        recipientEmail: recipientEmail,
                        recipientName: user.displayName || 'Customer',
                        giftCardCode: promoGiftCardCode,
                        giftCardBalance: highestValue,
                        expirationDate: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toLocaleDateString(),
                        personalMessage: 'GOGO Special Offer - Free gift card with your purchase!',
                        isPromotional: true,
                        giftedTo: recipientEmail
                      };
                      
                      const result = await sendGiftCardEmail(giftCardEmailData);
                      
                      if (result.success) {
                        // Debug log removed
                        notifications.show({
                          title: '🎁 Promotional Gift Card Sent!',
                          message: `A free gift card worth $${highestValue} has been sent to ${recipientEmail}`,
                          color: 'green',
                          autoClose: 8000,
                        });
                      } else {
                        console.error('❌ Failed to send wallet promotional gift card email:', result.message);
                      }
                    } catch (emailError) {
                      console.error('❌ Error sending wallet promotional gift card email:', emailError);
                    }
                  } else {
                    console.error(`❌ Failed to create WALLET GOGO promotional gift card: ${promoGiftCardCode}`);
                  }
                } catch (promoError) {
                  console.error('❌ Exception during WALLET GOGO promotional gift card creation:', promoError);
                }
              }

              // Send comprehensive order confirmation via enhanced backend email system
              try {
                // Convert cart to gift card info (simplified for now)
                const giftCardInfo = cart.filter(item => item.isGiftCard).map(item => ({
                  code: `GC-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`, // This would be actual gift card codes
                  balance: getGiftCardCartValue(item),
                  expirationDate: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toLocaleDateString(),
                  isPromotional: false
                }));
                
                // Prepare invoice data for backend
                const invoiceData = {
                  recipientEmail: user?.email || '',
                  recipientName: user?.displayName || userProfile?.firstName || 'Customer',
                  orderID: pendingBookingId || 'N/A',
                  orderDate: new Date().toISOString(),
                  
                  // Event details
                  eventDate: calendarDateRange[0]?.toLocaleDateString() || new Date().toLocaleDateString(),
                  deliveryAddress: deliveryAddress || '',
                  deliveryTime: cartSettings.deliveryTime || '',
                  pickupTime: getEmailPickupTime(),
                  duration: `${cart.length > 0 ? '6' : '6'} hours`, // Default duration, adjust as needed
                  surface: undefined, // Add surface selection if available
                  
                  // Items (converting cart to the expected format)
                  rentalItems: cart.filter(item => !item.isGiftCard).map(item => ({
                    name: item.name,
                    quantity: item.quantity || 1,
                    price: item.price,
                    wetDry: item.wetDry
                  })),
                  lastMinuteAdditions: [],
                  
                  // Pricing
                  subtotal: cart.reduce((sum, item) => sum + item.price, 0),
                  surfaceAdjustment: 0,
                  timeAdjustment: 0,
                  deliveryCost: deliveryCost,
                  totalAmount: totalAmount,
                  
                  // Payment info
                  paymentType: paymentType as 'full' | 'deposit',
                  amountPaid: walletAppliedAmount,
                  remainingBalance: paymentType === 'deposit' ? totalAmount - depositAmount : 0,
                  paymentMethod: 'Wallet',
                  
                  // Gift cards and booking
                  giftCards: giftCardInfo,
                  bookingStatus: 'confirmed',
                  requiresPhoneCall: false, // Set based on your business logic
                  
                  // PayPal transaction details (none for wallet-only payments)
                  paypalOrderId: undefined,
                  paypalTransactionId: undefined
                };

                if (cart.some(item => !item.isGiftCard && !item.isMembership)) {
                // Send booking confirmation email through the backend email server
                try {
                  await sendBookingConfirmationEmail(invoiceData);
                  await markBookingConfirmationEmailSent(pendingBookingId || invoiceData.orderID);
                
                  // Debug log removed
                  // Debug log removed
                } catch (emailError) {
                  console.error(`📧 WALLET PAYMENT - Error sending order confirmation email for order ${pendingBookingId}:`, emailError);
                }
                }
              } catch (invoiceError) {
                console.error(`📧 WALLET PAYMENT - Error sending order confirmation email for order ${pendingBookingId}:`, invoiceError);
              }

              const message = paymentType === 'deposit' 
                ? `Deposit of $${walletAppliedAmount.toFixed(2)} paid with wallet. Remaining balance: $${(totalAmount - depositAmount).toFixed(2)}.`
                : `Full payment of $${walletAppliedAmount.toFixed(2)} completed with wallet.`;

              notifications.show({
                title: '✅ Payment Successful!',
                message: message,
                color: 'green',
                autoClose: 8000,
              });

              // Store cart data before clearing for order summary display
              setCompletedOrderCart([...cart]);

              if (!shouldRequireAuthorizationHold(bookingWithWalletCapture)) {
                // Clear all cart-related localStorage items
                localStorage.removeItem("cart");
                localStorage.removeItem("cart_wetDrySelections");
                localStorage.removeItem("cart_duration");
                localStorage.removeItem("cart_surface");
                localStorage.removeItem("cart_deliveryTime");
                localStorage.removeItem("cart_location");
                localStorage.removeItem("cart_giftCardValues");
                setCart([]);
              }
            }
          }
        }
      } else {
        // Handle gift card-only orders that don't have a pendingBookingId yet
        // (These orders went directly to payment step)
        const onlyGiftCards = cart.every(item => item.isGiftCard || item.isMembership);
        if (onlyGiftCards && cart.length > 0) {
          try {
            // Create the booking/order after successful payment
            console.log('Creating booking for gift card-only order after wallet payment');
            
            // Calculate total (should match what was charged)
            const giftCardTotal = cart.reduce((sum, item) => {
              const value = item.isGiftCard ? getGiftCardCartValue(item) : item.price;
              return sum + (value * (item.quantity || 1));
            }, 0);
            
            console.log('💰 Wallet gift card order totals:', {
              giftCardTotal,
              walletApplied: walletAppliedAmount
            });
            
            // Save booking for wallet payment (no PayPal IDs)
            const result = await saveBookingAndContract(
              'confirmed',
              'full',
              0 // depositAmount (full payment for gift cards)
            );
            
            if (result) {
              const { orderID } = result;
              setPendingBookingId(orderID);
              setPaymentId(`wallet-${Date.now()}`);
              setPaymentCompleted(true);
              setContractSigned(true);
              
              // Handle gift card creation
              const giftCardsInCart = cart.filter(item => item.isGiftCard);
              
              if (giftCardsInCart.length > 0) {
                for (const giftCardItem of giftCardsInCart) {
                  for (let i = 0; i < giftCardItem.quantity; i++) {
                    const giftCardCode = await generateUniqueGiftCardCode();
                    const giftCardValue = getGiftCardCartValue(giftCardItem);
                    
                    const success = await createGiftCardInDatabase(
                      giftCardCode,
                      giftCardValue,
                      user.uid,
                      user.email || '',
                      user.displayName || '',
                      false
                    );
                    
                    if (success) {
                      setGeneratedGiftCards(prev => [...prev, {
                        code: giftCardCode,
                        value: giftCardValue,
                        isPromotional: false
                      }]);
                      await sendCreatedGiftCardEmail(giftCardCode, giftCardValue, user.email || '', {
                        recipientName: user.displayName || userProfile?.firstName || 'Customer'
                      });
                    } else {
                      console.error(`❌ WALLET PAYMENT - Failed to create gift card: ${giftCardCode}`);
                    }
                  }
                }
              }

              // Create promotional gift card for BOGO discount if applicable
              if (isBogoGiftCardActive && giftCardsInCart.length > 0 && user) {
                try {
                  let highestValue = 0;
                  for (const giftCardItem of giftCardsInCart) {
                    const value = getGiftCardCartValue(giftCardItem);
                    if (value > highestValue) {
                      highestValue = value;
                    }
                  }
                  
                  highestValue = bogoFreeGiftCardValue || highestValue;
                  const promoGiftCardCode = await generateUniqueGiftCardCode();
                  const recipientEmail = promotionalGiftCardEmail || user.email || '';
                  
                  const success = await createGiftCardInDatabase(
                    promoGiftCardCode,
                    highestValue,
                    user.uid,
                    user.email || '',
                    user.displayName || '',
                    true,
                    recipientEmail,
                    user.uid
                  );
                  
                  if (success) {
                    setGeneratedGiftCards(prev => [...prev, {
                      code: promoGiftCardCode,
                      value: highestValue,
                      isPromotional: true
                    }]);
                    await sendCreatedGiftCardEmail(promoGiftCardCode, highestValue, recipientEmail, {
                      recipientName: user.displayName || userProfile?.firstName || 'Customer',
                      personalMessage: 'GOGO Special Offer - Free gift card with your purchase!',
                      isPromotional: true
                    });
                  } else {
                    console.error('❌ Failed to create promotional gift card');
                  }
                } catch (promoError) {
                  console.error('❌ Error creating promotional gift card:', promoError);
                }
              }
              
              // Track discount usage (homepage discounts OR promo codes)
              if (appliedPromoCode && promoDiscountAmount > 0) {
                try {
                  await trackDiscountUsage({
                    type: 'promoCode',
                    code: appliedPromoCode.code,
                    id: appliedPromoCode.id,
                    amount: promoDiscountAmount,
                    description: appliedPromoCode.description
                  });
                  setAppliedPromoCode(null);
                  console.log(`✅ Promo code '${appliedPromoCode.code}' tracked and cleared`);
                } catch (discountError) {
                  console.error('❌ Error tracking promo code usage:', discountError);
                }
              } else if (discountCalculation?.hasValidDiscount && discountCalculation?.appliedDiscount) {
                try {
                  await trackDiscountUsage({
                    type: discountCalculation.appliedDiscount,
                    amount: discountCalculation.discountAmount,
                    description: discountCalculation.appliedDiscount === 'sunday10' ? 'Sunday 10% Off' :
                                discountCalculation.appliedDiscount === 'freeGame' ? 'Free Game' :
                                discountCalculation.appliedDiscount === 'bogoGiftCard' ? 'BOGO Gift Card' : 'Discount'
                  });
                  const discountMarked = await markDiscountAsUsed(discountCalculation.appliedDiscount);
                  if (discountMarked) {
                    console.log(`✅ Discount '${discountCalculation.appliedDiscount}' marked as used for user`);
                    clearDiscounts();
                    console.log(`✅ Discount state cleared from localStorage`);
                  }
                } catch (discountError) {
                  console.error('❌ Error marking discount as used:', discountError);
                }
              }
              
              // Track gift card usage if applied - Wallet gift card order
              if (appliedGiftCard && appliedGiftCard.appliedAmount > 0) {
                try {
                  await trackGiftCardUsage(appliedGiftCard.code, appliedGiftCard.appliedAmount, orderID);
                  console.log(`✅ Gift card usage tracked: ${appliedGiftCard.code}`);
                  setAppliedGiftCard(null);
                } catch (giftCardError) {
                  console.error('❌ Error tracking gift card usage:', giftCardError);
                }
              }
              
              notifications.show({
                title: '✅ Payment Successful!',
                message: `Full payment of $${walletAppliedAmount.toFixed(2)} completed with wallet.`,
                color: 'green',
                autoClose: 8000,
              });

              // Store cart data before clearing
              setCompletedOrderCart([...cart]);

              // Clear all cart-related localStorage items
              localStorage.removeItem("cart");
              localStorage.removeItem("cart_wetDrySelections");
              localStorage.removeItem("cart_duration");
              localStorage.removeItem("cart_surface");
              localStorage.removeItem("cart_deliveryTime");
              localStorage.removeItem("cart_location");
              localStorage.removeItem("cart_giftCardValues");
              setCart([]);
            } else {
              throw new Error("Failed to create booking for gift card order");
            }
          } catch (giftCardBookingError) {
            console.error('❌ Error creating gift card booking:', giftCardBookingError);
            throw giftCardBookingError;
          }
        }
      }
    } catch (error) {
      console.error('Wallet payment error:', error);
      notifications.show({
        title: '❌ Payment Failed',
        message: 'There was an error processing your wallet payment. Please try again.',
        color: 'red',
        autoClose: 5000,
      });
    } finally {
      setProcessingPayment(false);
    }
  };

  const onPayPalApprove = async (data: any, actions: any) => {
    setProcessingPayment(true);
    
    try {
      const details = await actions.order.capture();
      
      // Extract all relevant PayPal IDs
      const paypalOrderId = details.id; // This is the order ID (for overall order reference)
      const captureDetails = details.purchase_units[0]?.payments?.captures[0];
      const captureId = captureDetails?.id; // This is the capture ID (used for refunds)
      const transactionId = captureDetails?.supplementary_data?.related_ids?.order_id ||
                           captureDetails?.id; // Transaction ID (appears in PayPal reports)
      const payPalAmount = parseFloat(details.purchase_units[0].amount.value);
      
      console.log('💳 PayPal Payment Captured:', {
        orderId: paypalOrderId,
        captureId: captureId,
        transactionId: transactionId,
        amount: payPalAmount
      });

      // Call server-side capture to get vault information if card saving is enabled
      if (saveCardInfo && user) {
        try {
          console.log('🔐 Fetching vault information from server...');
          
          const { app } = await import('../components/FirebaseConfig');
          const { getFunctions, httpsCallable } = await import('firebase/functions');
          const functions = getFunctions(app);
          
          const captureOrderFn = httpsCallable(functions, 'capturePayPalVaultOrder');
          const vaultResult = await captureOrderFn({ orderId: paypalOrderId });
          const vaultData = (vaultResult.data as any);
          
          console.log('💳 Vault response:', vaultData);
          
          if (vaultData.success && vaultData.vaultData) {
            const vault = vaultData.vaultData;
            
            // Save the card information to Firestore
            if (vault.vaultId && vault.brand && vault.last4) {
              console.log('💾 Saving card to Firestore:', {
                vaultId: vault.vaultId,
                brand: vault.brand,
                last4: vault.last4,
                customerId: vault.customerId
              });
              
              const { addSavedPaymentMethod } = await import('../utils/databaseUtils');
              const { doc, setDoc } = await import('firebase/firestore');
              const { firestore } = await import('../components/FirebaseConfig');
              
              // Save the customer ID for future use
              if (vault.customerId) {
                const paymentInfoRef = doc(firestore, `users/${user.uid}/paymentInfo/data`);
                await setDoc(paymentInfoRef, {
                  paypalCustomerId: vault.customerId
                }, { merge: true });
                console.log('✅ Customer ID saved');
              }
              
              // Add the payment method
              const cardSaved = await addSavedPaymentMethod(user.uid, {
                type: 'card',
                paypalVaultId: vault.vaultId,
                cardType: vault.brand,
                lastFour: vault.last4,
                isDefault: false
              });
              
              if (cardSaved) {
                console.log('✅ Card saved successfully!');
                notifications.show({
                  title: '💳 Card Saved',
                  message: `Your ${vault.brand} ending in ${vault.last4} has been saved for future use!`,
                  color: 'green',
                  autoClose: 5000,
                });
              } else {
                console.log('⚠️ Card was not saved (possibly duplicate or limit reached)');
              }
            } else if (vault.status === 'APPROVED') {
              console.log('⏳ Vault status is APPROVED - card will be saved asynchronously');
              notifications.show({
                title: 'Card Being Saved',
                message: 'Your card is being processed and will be available soon.',
                color: 'blue',
                autoClose: 5000,
              });
            }
          } else {
            console.log('ℹ️ No vault data returned - card was not saved');
          }
        } catch (vaultError) {
          console.error('❌ Error processing vault data:', vaultError);
          // Don't fail the payment if card saving fails
        }
      }
      
      // Handle wallet transaction if wallet was used
      let walletTransactionId = null;
      if (useWalletFirst && walletAppliedAmount > 0 && user) {
        try {
          // Debug log removed}`);
          
          const walletTransactionSuccess = await addWalletTransaction(user.uid, {
            amount: -walletAppliedAmount, // Negative amount for deduction
            type: 'withdrawal',
            description: `Order payment - ${cart.length} item(s)`,
            orderID: data.orderID,
            paypalTransactionId: captureId
          });
          
          if (walletTransactionSuccess) {
            // Debug log removed
            // Refresh wallet data
            const updatedWallet = await getUserWallet(user.uid);
            setUserWallet(updatedWallet);
          } else {
            console.error('Failed to create wallet transaction');
          }
        } catch (walletError) {
          console.error('Wallet transaction error:', walletError);
        }
      }
      
      // Calculate total paid amount (PayPal + Wallet)
      const totalPaidAmount = payPalAmount + walletAppliedAmount;
      
      // Store the actual amount paid for display purposes
      setActualAmountPaid(totalPaidAmount);
      
      if (pendingBookingId) {
        // Load existing booking to get total amount and current status
        const existingBooking = await loadBookingData(pendingBookingId);
        if (existingBooking) {
          // Calculate correct totalAmount by removing old tip and adding current tip
          const oldTip = existingBooking.paymentDetails.tip || 0;
          const baseTotalAmount = existingBooking.orderDetails.totalAmount - oldTip;
          const totalAmount = paymentBooking === pendingBookingId ? existingBooking.paymentDetails.totalAmount : baseTotalAmount + tipAmount;
          
          // Check if this is completing a deposited booking
          const isCompletingDeposit = existingBooking.status === 'deposited' || paymentBooking === pendingBookingId;
          const previousPayment = existingBooking.paymentDetails;
          const previousDepositAmount = Math.max(0, previousPayment.totalPaid ??
            (paymentBooking === pendingBookingId && previousPayment.remainingBalance != null
              ? previousPayment.totalAmount - previousPayment.remainingBalance
              : previousPayment.depositAmount || 0));
          
          // Determine deposit amount based on payment type and existing deposit
          let depositAmount: number;
          if (isCompletingDeposit) {
            // Add the new payment to the existing deposit
            depositAmount = previousDepositAmount + totalPaidAmount;
          } else if (paymentType === 'deposit') {
            depositAmount = totalPaidAmount; // The total paid amount (PayPal + Wallet) is the deposit
          } else {
            depositAmount = totalPaidAmount; // Full payment means the full amount is the deposit
          }
          
          // Update booking status based on payment using the new utility function
          const statusUpdated = await updateBookingStatusBasedOnPayment(pendingBookingId, depositAmount, totalAmount);
          
          if (statusUpdated) {
            // Get the updated booking with the new status before updating payment details
            const updatedBooking = await loadBookingData(pendingBookingId);
            if (!updatedBooking) {
              throw new Error("Could not load updated booking data");
            }
            
            // Update both orderDetails and paymentDetails with correct totalAmount
            updatedBooking.orderDetails.totalAmount = totalAmount;
            updatedBooking.orderDetails.notes = eventNotes;
            updatedBooking.paymentDetails.totalAmount = totalAmount;
            updatedBooking.paymentDetails.depositAmount = depositAmount;
            if (paymentBooking === pendingBookingId) updatedBooking.paymentDetails.totalPaid = depositAmount;
            updatedBooking.paymentDetails.remainingBalance = totalAmount - depositAmount;
            updatedBooking.paymentDetails.tip = tipAmount;
            updatedBooking.paymentDetails.paypalOrderId = paypalOrderId;
            (updatedBooking.paymentDetails as any).paypalCaptureId = captureId; // Store capture ID for refunds
            (updatedBooking.paymentDetails as any).paypalTransactionId = transactionId; // Store transaction ID for reports
            updatedBooking.paymentDetails.paymentStatus = 'completed';
            updatedBooking.paymentDetails.paymentDate = new Date().toISOString();
            updatedBooking.updatedAt = new Date().toISOString();
            
            // Update all items with capture IDs (wallet if used, plus PayPal capture ID)
            const bookingWithCaptureIds = updateItemCaptureIds(updatedBooking, captureId, useWalletFirst && walletAppliedAmount > 0);

            // Add payment to payment history
            if (!bookingWithCaptureIds.paymentDetails.paymentHistory) {
              bookingWithCaptureIds.paymentDetails.paymentHistory = [];
            }
            bookingWithCaptureIds.paymentDetails.paymentHistory.push({
              paypalOrderId: paypalOrderId,
              paypalCaptureId: captureId,
              paypalTransactionId: transactionId,
              amount: totalPaidAmount,
              timestamp: new Date().toISOString(),
              paymentType: isCompletingDeposit ? 'remaining_balance' : (paymentType === 'deposit' ? 'deposit' : 'full'),
              paymentMethod: useWalletFirst && walletAppliedAmount > 0 
                ? `PayPal: $${payPalAmount.toFixed(2)}, Wallet: $${walletAppliedAmount.toFixed(2)}`
                : 'PayPal'
            });
            
            const success = await saveBookingData(bookingWithCaptureIds);
            if (success) {
              setPaymentId(captureId);
              if (bookingWithCaptureIds.paymentDetails.authorizationHold) {
                setAuthorizationHoldRequired(false);
                setAuthorizationHoldCompleted(true);
              } else {
                beginAuthorizationHoldStep(bookingWithCaptureIds);
              }
              setPaymentCompleted(true);
              
              // Track discount usage (homepage discounts OR promo codes) - PayPal payment for existing booking
              if (appliedPromoCode && promoDiscountAmount > 0) {
                try {
                  await trackDiscountUsage({
                    type: 'promoCode',
                    code: appliedPromoCode.code,
                    id: appliedPromoCode.id,
                    amount: promoDiscountAmount,
                    description: appliedPromoCode.description
                  });
                  setAppliedPromoCode(null);
                  console.log(`✅ Promo code '${appliedPromoCode.code}' tracked and cleared`);
                } catch (discountError) {
                  console.error('❌ Error tracking promo code usage:', discountError);
                }
              } else if (discountCalculation?.hasValidDiscount && discountCalculation?.appliedDiscount) {
                try {
                  await trackDiscountUsage({
                    type: discountCalculation.appliedDiscount,
                    amount: discountCalculation.discountAmount,
                    description: discountCalculation.appliedDiscount === 'sunday10' ? 'Sunday 10% Off' :
                                discountCalculation.appliedDiscount === 'freeGame' ? 'Free Game' :
                                discountCalculation.appliedDiscount === 'bogoGiftCard' ? 'BOGO Gift Card' : 'Discount'
                  });
                  const discountMarked = await markDiscountAsUsed(discountCalculation.appliedDiscount);
                  if (discountMarked) {
                    console.log(`✅ Discount '${discountCalculation.appliedDiscount}' marked as used for user`);
                    clearDiscounts();
                    console.log(`✅ Discount state cleared from localStorage`);
                  } else {
                    console.warn(`⚠️ Failed to mark discount '${discountCalculation.appliedDiscount}' as used`);
                  }
                } catch (discountError) {
                  console.error('❌ Error marking discount as used:', discountError);
                }
              }
              
              // Track gift card usage if applied
              if (appliedGiftCard && appliedGiftCard.appliedAmount > 0) {
                try {
                  await trackGiftCardUsage(appliedGiftCard.code, appliedGiftCard.appliedAmount, pendingBookingId);
                  console.log(`✅ Gift card usage tracked: ${appliedGiftCard.code}`);
                  // Clear applied gift card after successful payment
                  setAppliedGiftCard(null);
                } catch (giftCardError) {
                  console.error('❌ Error tracking gift card usage:', giftCardError);
                }
              }
              
              // Delete pending/deferred bookings with overlapping items
              if (user && bookingWithCaptureIds.orderDetails?.items) {
                const itemNames = bookingWithCaptureIds.orderDetails.items.map(item => item.name);
                await deletePendingBookingsWithOverlappingItems(
                  user.uid,
                  pendingBookingId,
                  itemNames
                );
              }
              
              // Use the status from the updated booking
              const finalStatus = bookingWithCaptureIds.status || 'unknown';
              
              let message: string;
              if (paymentType === 'deposit') {
                const walletPart = useWalletFirst && walletAppliedAmount > 0 ? ` (PayPal: $${payPalAmount.toFixed(2)}, Wallet: $${walletAppliedAmount.toFixed(2)})` : '';
                message = `Deposit of $${totalPaidAmount.toFixed(2)}${walletPart} received. Booking status: ${finalStatus}. Remaining balance: $${(totalAmount - depositAmount).toFixed(2)}.`;
              } else {
                const walletPart = useWalletFirst && walletAppliedAmount > 0 ? ` (PayPal: $${payPalAmount.toFixed(2)}, Wallet: $${walletAppliedAmount.toFixed(2)})` : '';
                message = `Full payment of $${totalPaidAmount.toFixed(2)}${walletPart} completed. Booking confirmed successfully.`;
              }
              
              notifications.show({
                title: '✅ Payment Successful!',
                message: message,
                color: 'green',
                autoClose: 8000,
              });
              
              // Create gift card database entries for purchased gift cards
              const giftCardsInCart = cart.filter(item => item.isGiftCard);
              // Debug log removed));
              // Debug log removed
              
              if (giftCardsInCart.length > 0 && user) {
                let anyGiftCardFailed = false;
                try {
                  // Debug log removed
                  for (const giftCardItem of giftCardsInCart) {
                    // Log all fields for debugging
                    // Debug log removed);
                    const quantity = giftCardItem.quantity || 1;
                    const value = getGiftCardCartValue(giftCardItem);
                    if (!value || value < 50) {
                      console.error('❌ Invalid gift card value:', value, giftCardItem);
                      anyGiftCardFailed = true;
                      continue;
                    }
                    for (let i = 0; i < quantity; i++) {
                      const giftCardCode = await generateUniqueGiftCardCode();
                      // Debug log removed
                      const success = await createGiftCardInDatabase(
                        giftCardCode,
                        value,
                        user.uid,
                        user.email || '',
                        user.displayName || '',
                        false // isGift = false for purchased cards
                      );
                      if (success) {
                        // Debug log removed
                        // Track generated gift card for display
                        setGeneratedGiftCards(prev => [...prev, {
                          code: giftCardCode,
                          value: value,
                          isPromotional: false
                        }]);
                        await sendCreatedGiftCardEmail(giftCardCode, value, user.email || '', {
                          recipientName: user.displayName || userProfile?.firstName || 'Customer'
                        });
                      } else {
                        console.error(`❌ Failed to create gift card: ${giftCardCode} - $${value}`);
                        anyGiftCardFailed = true;
                      }
                    }
                  }
                  if (anyGiftCardFailed) {
                    notifications.show({
                      title: '⚠️ Gift Card Warning',
                      message: 'Some gift cards failed to be created. Please check the logs or contact support.',
                      color: 'yellow',
                      autoClose: 12000,
                    });
                  } else {
                    // Debug log removed
                  }
                } catch (giftCardError) {
                  console.error('❌ Exception during gift card creation:', giftCardError);
                  notifications.show({
                    title: '⚠️ Gift Card Error',
                    message: 'Payment successful, but there was an error creating gift card entries. Please contact support.',
                    color: 'red',
                    autoClose: 12000,
                  });
                }
              } else {
                // Debug log removed
              }

              // Create promotional gift card for GOGO discount if applicable
              if (isBogoGiftCardActive && giftCardsInCart.length > 0 && user) {
                try {
                  // Debug log removed
                  
                  // Find the highest value gift card in the cart
                  let highestValue = 0;
                  for (const giftCardItem of giftCardsInCart) {
                    const value = getGiftCardCartValue(giftCardItem);
                    if (value > highestValue) {
                      highestValue = value;
                    }
                  }
                  
                  // Debug log removed
                  
                  highestValue = bogoFreeGiftCardValue || highestValue;
                  const promoGiftCardCode = await generateUniqueGiftCardCode();
                  const recipientEmail = promotionalGiftCardEmail || user.email || '';
                  
                  const success = await createGiftCardInDatabase(
                    promoGiftCardCode,
                    highestValue,
                    user.uid,
                    user.email || '',
                    user.displayName || '',
                    true, // isGift = true for promotional cards
                    recipientEmail, // giftedTo parameter
                    user.uid // restrictedForUserId - prevent purchaser from redeeming
                  );
                  
                  if (success) {
                    // Debug log removed
                    // Track promotional gift card for display
                    setGeneratedGiftCards(prev => [...prev, {
                      code: promoGiftCardCode,
                      value: highestValue,
                      isPromotional: true
                    }]);
                    
                    // Send separate gift card email for promotional gift card
                    try {
                      await sendCreatedGiftCardEmail(promoGiftCardCode, highestValue, recipientEmail, {
                        recipientName: user.displayName || 'Customer',
                        personalMessage: 'GOGO Special Offer - Free gift card with your purchase!',
                      isPromotional: true
                    });
                      notifications.show({
                        title: '🎁 Promotional Gift Card Sent!',
                        message: `A free gift card worth $${highestValue} has been sent to ${recipientEmail}`,
                        color: 'green',
                        autoClose: 8000,
                      });
                    } catch (emailError) {
                      console.error('❌ Error sending promotional gift card email:', emailError);
                    }
                  } else {
                    console.error(`❌ Failed to create GOGO promotional gift card: ${promoGiftCardCode}`);
                  }
                } catch (promoError) {
                  console.error('❌ Exception during GOGO promotional gift card creation:', promoError);
                }
              }

              // Send comprehensive order confirmation via enhanced backend email system
              try {
                // Debug log removed
                
                // Convert cart to gift card info (simplified for now)
                const giftCardInfo = cart.filter(item => item.isGiftCard).map(item => ({
                  code: `GC-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`, // This would be actual gift card codes
                  balance: getGiftCardCartValue(item),
                  expirationDate: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toLocaleDateString(),
                  isPromotional: false
                }));
                
                // Prepare invoice data for backend
                const invoiceData = {
                  recipientEmail: user?.email || '',
                  recipientName: user?.displayName || userProfile?.firstName || 'Customer',
                  orderID: pendingBookingId || 'N/A',
                  orderDate: new Date().toISOString(),
                  
                  // Event details
                  eventDate: calendarDateRange[0]?.toLocaleDateString() || new Date().toLocaleDateString(),
                  deliveryAddress: deliveryAddress || '',
                  deliveryTime: cartSettings.deliveryTime || '',
                  pickupTime: getEmailPickupTime(),
                  duration: `${cart.length > 0 ? '6' : '6'} hours`, // Default duration, adjust as needed
                  surface: undefined, // Add surface selection if available
                  
                  // Items (converting cart to the expected format)
                  rentalItems: cart.filter(item => !item.isGiftCard).map(item => ({
                    name: item.name,
                    quantity: item.quantity || 1,
                    price: item.price,
                    wetDry: item.wetDry
                  })),
                  lastMinuteAdditions: [],
                  
                  // Pricing
                  subtotal: cart.reduce((sum, item) => sum + item.price, 0),
                  surfaceAdjustment: 0,
                  timeAdjustment: 0,
                  deliveryCost: deliveryCost,
                  totalAmount: totalAmount,
                  
                  // Payment info
                  paymentType: paymentType as 'full' | 'deposit',
                  amountPaid: totalPaidAmount,
                  remainingBalance: paymentType === 'deposit' ? totalAmount - depositAmount : 0,
                  paymentMethod: useWalletFirst && walletAppliedAmount > 0 
                    ? `PayPal ($${payPalAmount.toFixed(2)}) + Wallet ($${walletAppliedAmount.toFixed(2)})`
                    : 'PayPal',
                  
                  // Gift cards and booking
                  giftCards: giftCardInfo,
                  bookingStatus: finalStatus || 'confirmed',
                  requiresPhoneCall: false, // Set based on your business logic
                  
                  // PayPal transaction details (for reference)
                  paypalOrderId: paypalOrderId,
                  paypalCaptureId: captureId,
                  paypalTransactionId: transactionId
                };

                // Debug log removed

                if (cart.some(item => !item.isGiftCard && !item.isMembership)) {
                // Send booking confirmation email through the backend email server
                try {
                  await sendBookingConfirmationEmail(invoiceData);
                  await markBookingConfirmationEmailSent(pendingBookingId || invoiceData.orderID);
                
                  // Debug log removed
                  // Debug log removed
                  
                  // Show user notification
                  notifications.show({
                    title: '📧 Email Sent',
                    message: 'Order confirmation email sent successfully!',
                    color: 'green',
                    autoClose: 5000,
                  });
                } catch (emailError) {
                  console.warn(`⚠️ PAYPAL PAYMENT - Order confirmation email had issues for order ${pendingBookingId}:`, emailError);
                  
                  // Show user notification
                  notifications.show({
                    title: '⚠️ Email Issue',
                    message: 'Order confirmed but email may be delayed. Check your inbox in a few minutes.',
                    color: 'yellow',
                    autoClose: 8000,
                  });
                }
                }
              } catch (invoiceError) {
                console.error(`❌ PAYPAL PAYMENT - Error sending order confirmation email for order ${pendingBookingId}:`, invoiceError);
                
                // Show user notification
                notifications.show({
                  title: '❌ Email Error',
                  message: 'Order confirmed but confirmation email failed. Please save your order details.',
                  color: 'red',
                  autoClose: 10000,
                });
              }
              
              // Save payment method if user opted in
              if (saveCardInfo && user) {
                try {
                  console.log('💾 Attempting to save payment method...');
                  console.log('💾 Full details object:', details);
                  console.log('💾 Payment source (order level):', details.payment_source);
                  console.log('💾 Payment source (capture level):', captureDetails?.payment_source);
                  console.log('💾 Payer info:', details.payer);
                  
                  // Check multiple locations for payment_source
                  const paymentSource = details.payment_source || 
                                       captureDetails?.payment_source ||
                                       details.payer?.payment_source;
                  
                  if (!paymentSource) {
                    console.log('⚠️ No payment_source found - card vaulting may not be enabled');
                    console.log('⚠️ This might happen if the order was created without vault attributes');
                    return; // Exit early if no payment source
                  }
                  
                  console.log('💾 Found payment source:', paymentSource);
                  
                  const currentPaymentInfo = await getUserPaymentInfo(user.uid);
                  
                  if (currentPaymentInfo) {
                    // Extract card or PayPal information
                    let paymentMethod: any = null;
                    
                    if (paymentSource.card) {
                      const cardData = paymentSource.card;
                      console.log('💳 Card data found:', cardData);
                      
                      // Check if we already have this card (same brand and last4)
                      const isDuplicate = currentPaymentInfo.savedPaymentMethods.some(
                        (method: any) => method.type === 'card' && 
                                  method.cardType?.toLowerCase() === cardData.brand?.toLowerCase() && 
                                  method.lastFour === cardData.last_digits
                      );
                      
                      if (isDuplicate) {
                        console.log('⚠️ Card already saved, skipping duplicate');
                      } else if (currentPaymentInfo.savedPaymentMethods.length >= 5) {
                        console.log('⚠️ Maximum of 5 payment methods reached');
                        notifications.show({
                          title: '⚠️ Card Limit Reached',
                          message: 'You have reached the maximum of 5 saved cards. Remove one to add a new card.',
                          color: 'yellow',
                          autoClose: 6000,
                        });
                      } else {
                        // Extract vault ID if available, otherwise use a payment identifier
                        const vaultId = cardData.attributes?.vault?.id || 
                                       cardData.vault_id || 
                                       details.id;
                        
                        paymentMethod = {
                          paypalVaultId: vaultId,
                          type: 'card' as const,
                          lastFour: cardData.last_digits || '',
                          cardType: cardData.brand || 'Unknown',
                          expiryMonth: cardData.expiry?.substring(5, 7) || '',
                          expiryYear: cardData.expiry?.substring(0, 4) || '',
                          isDefault: currentPaymentInfo.savedPaymentMethods.length === 0
                        };
                        
                        console.log('💾 Saving card payment method:', paymentMethod);
                        const saved = await addSavedPaymentMethod(user.uid, paymentMethod);
                        
                        if (saved) {
                          console.log('✅ Card payment method saved successfully');
                          notifications.show({
                            title: '💳 Card Saved',
                            message: `${paymentMethod.cardType} ending in ${paymentMethod.lastFour} has been saved for future use`,
                            color: 'blue',
                            autoClose: 5000,
                          });
                        }
                      }
                    } else if (paymentSource.paypal) {
                      const paypalData = paymentSource.paypal;
                      console.log('💙 PayPal data found:', paypalData);
                      
                      // Check if we already have a PayPal account saved with this email/account ID
                      const isDuplicate = currentPaymentInfo.savedPaymentMethods.some(
                        (method: any) => method.type === 'paypal' && 
                                  method.paypalVaultId === (paypalData.attributes?.vault?.id || paypalData.account_id)
                      );
                      
                      if (isDuplicate) {
                        console.log('⚠️ PayPal account already saved, skipping duplicate');
                      } else if (currentPaymentInfo.savedPaymentMethods.length >= 5) {
                        console.log('⚠️ Maximum of 5 payment methods reached');
                        notifications.show({
                          title: '⚠️ Payment Method Limit Reached',
                          message: 'You have reached the maximum of 5 saved payment methods.',
                          color: 'yellow',
                          autoClose: 6000,
                        });
                      } else {
                        const vaultId = paypalData.attributes?.vault?.id || 
                                       paypalData.vault_id || 
                                       paypalData.account_id || 
                                       details.id;
                        
                        paymentMethod = {
                          paypalVaultId: vaultId,
                          type: 'paypal' as const,
                          isDefault: currentPaymentInfo.savedPaymentMethods.length === 0
                        };
                        
                        console.log('💾 Saving PayPal payment method:', paymentMethod);
                        const saved = await addSavedPaymentMethod(user.uid, paymentMethod);
                        
                        if (saved) {
                          console.log('✅ PayPal payment method saved successfully');
                          notifications.show({
                            title: '💙 PayPal Saved',
                            message: 'PayPal account has been saved for future use',
                            color: 'blue',
                            autoClose: 5000,
                          });
                        }
                      }
                    }
                  }
                } catch (saveError) {
                  console.error('Error saving payment method:', saveError);
                  // Don't show error to user as payment was successful
                }
              }
              
              // Store cart data before clearing for order summary display
              setCompletedOrderCart([...cart]);

              if (!shouldRequireAuthorizationHold(bookingWithCaptureIds) || bookingWithCaptureIds.paymentDetails.authorizationHold) {
                // Clear all cart-related localStorage items after successful payment
                localStorage.removeItem("cart");
                localStorage.removeItem("cart_wetDrySelections");
                localStorage.removeItem("cart_duration");
                localStorage.removeItem("cart_surface");
                localStorage.removeItem("cart_deliveryTime");
                localStorage.removeItem("cart_location");
                localStorage.removeItem("cart_giftCardValues");
                setCart([]);
              }
              
              // Debug log removed
              // Debug log removed
            } else {
              throw new Error("Failed to update booking payment details");
            }
          } else {
            throw new Error("Failed to update booking status after payment");
          }
        } else {
          throw new Error("Could not find existing booking to update");
        }
      } else {
        // Handle gift card-only orders that don't have a pendingBookingId yet
        // (These orders went directly to payment step)
        const onlyGiftCards = cart.every(item => item.isGiftCard || item.isMembership);
        if (onlyGiftCards && cart.length > 0) {
          try {
            console.log('Creating booking for gift card-only order after PayPal payment');
            
            // Calculate total (should match what was charged)
            const giftCardTotal = cart.reduce((sum, item) => {
              const value = item.isGiftCard ? getGiftCardCartValue(item) : item.price;
              return sum + (value * (item.quantity || 1));
            }, 0);
            
            console.log('💳 Gift card order totals:', {
              payPalAmount,
              giftCardTotal,
              walletApplied: walletAppliedAmount,
              totalPaid: totalPaidAmount
            });
            
            // Save booking with payment details
            const result = await saveBookingAndContract(
              'confirmed',
              'full',
              0, // depositAmount (full payment for gift cards)
              paypalOrderId,
              captureId,
              transactionId
            );
            
            if (result) {
              const { orderID } = result;
              setPendingBookingId(orderID);
              setPaymentId(captureId);
              setPaymentCompleted(true);
              setContractSigned(true);
              
              // Create gift card database entries for purchased gift cards
              const giftCardsInCart = cart.filter(item => item.isGiftCard);
              
              if (giftCardsInCart.length > 0 && user) {
                let anyGiftCardFailed = false;
                try {
                  for (const giftCardItem of giftCardsInCart) {
                    const quantity = giftCardItem.quantity || 1;
                    const value = getGiftCardCartValue(giftCardItem);
                    if (!value || value < 50) {
                      console.error('❌ Invalid gift card value:', value, giftCardItem);
                      anyGiftCardFailed = true;
                      continue;
                    }
                    for (let i = 0; i < quantity; i++) {
                      const giftCardCode = await generateUniqueGiftCardCode();
                      const success = await createGiftCardInDatabase(
                        giftCardCode,
                        value,
                        user.uid,
                        user.email || '',
                        user.displayName || '',
                        false
                      );
                      if (success) {
                        setGeneratedGiftCards(prev => [...prev, {
                          code: giftCardCode,
                          value: value,
                          isPromotional: false
                        }]);
                        await sendCreatedGiftCardEmail(giftCardCode, value, user.email || '', {
                          recipientName: user.displayName || userProfile?.firstName || 'Customer'
                        });
                      } else {
                        console.error(`❌ Failed to create gift card: ${giftCardCode} - $${value}`);
                        anyGiftCardFailed = true;
                      }
                    }
                  }
                  if (anyGiftCardFailed) {
                    notifications.show({
                      title: '⚠️ Gift Card Warning',
                      message: 'Some gift cards failed to be created. Please contact support.',
                      color: 'yellow',
                      autoClose: 12000,
                    });
                  }
                } catch (giftCardError) {
                  console.error('❌ Exception during gift card creation:', giftCardError);
                  notifications.show({
                    title: '⚠️ Gift Card Error',
                    message: 'Payment successful, but there was an error creating gift card entries. Please contact support.',
                    color: 'red',
                    autoClose: 12000,
                  });
                }
              }

              // Create promotional gift card for BOGO discount if applicable
              if (isBogoGiftCardActive && giftCardsInCart.length > 0 && user) {
                try {
                  let highestValue = 0;
                  for (const giftCardItem of giftCardsInCart) {
                    const value = getGiftCardCartValue(giftCardItem);
                    if (value > highestValue) {
                      highestValue = value;
                    }
                  }
                  
                  highestValue = bogoFreeGiftCardValue || highestValue;
                  const promoGiftCardCode = await generateUniqueGiftCardCode();
                  const recipientEmail = promotionalGiftCardEmail || user.email || '';
                  
                  const success = await createGiftCardInDatabase(
                    promoGiftCardCode,
                    highestValue,
                    user.uid,
                    user.email || '',
                    user.displayName || '',
                    true,
                    recipientEmail,
                    user.uid
                  );
                  
                  if (success) {
                    setGeneratedGiftCards(prev => [...prev, {
                      code: promoGiftCardCode,
                      value: highestValue,
                      isPromotional: true
                    }]);
                    await sendCreatedGiftCardEmail(promoGiftCardCode, highestValue, recipientEmail, {
                      recipientName: user.displayName || userProfile?.firstName || 'Customer',
                      personalMessage: 'GOGO Special Offer - Free gift card with your purchase!',
                      isPromotional: true
                    });
                  } else {
                    console.error('❌ Failed to create promotional gift card');
                  }
                } catch (promoError) {
                  console.error('❌ Error creating promotional gift card:', promoError);
                }
              }
              
              // Track discount usage (homepage discounts OR promo codes)
              if (appliedPromoCode && promoDiscountAmount > 0) {
                try {
                  await trackDiscountUsage({
                    type: 'promoCode',
                    code: appliedPromoCode.code,
                    id: appliedPromoCode.id,
                    amount: promoDiscountAmount,
                    description: appliedPromoCode.description
                  });
                  setAppliedPromoCode(null);
                  console.log(`✅ Promo code '${appliedPromoCode.code}' tracked and cleared`);
                } catch (discountError) {
                  console.error('❌ Error tracking promo code usage:', discountError);
                }
              } else if (discountCalculation?.hasValidDiscount && discountCalculation?.appliedDiscount) {
                try {
                  await trackDiscountUsage({
                    type: discountCalculation.appliedDiscount,
                    amount: discountCalculation.discountAmount,
                    description: discountCalculation.appliedDiscount === 'sunday10' ? 'Sunday 10% Off' :
                                discountCalculation.appliedDiscount === 'freeGame' ? 'Free Game' :
                                discountCalculation.appliedDiscount === 'bogoGiftCard' ? 'BOGO Gift Card' : 'Discount'
                  });
                  const discountMarked = await markDiscountAsUsed(discountCalculation.appliedDiscount);
                  if (discountMarked) {
                    console.log(`✅ Discount '${discountCalculation.appliedDiscount}' marked as used`);
                    clearDiscounts();
                  }
                } catch (discountError) {
                  console.error('❌ Error marking discount as used:', discountError);
                }
              }
              
              // Track gift card usage if applied - PayPal gift card order
              if (appliedGiftCard && appliedGiftCard.appliedAmount > 0) {
                try {
                  await trackGiftCardUsage(appliedGiftCard.code, appliedGiftCard.appliedAmount, orderID);
                  console.log(`✅ Gift card usage tracked: ${appliedGiftCard.code}`);
                  setAppliedGiftCard(null);
                } catch (giftCardError) {
                  console.error('❌ Error tracking gift card usage:', giftCardError);
                }
              }
              
              const message = paymentType === 'deposit' 
                ? `Deposit of $${totalPaidAmount.toFixed(2)} paid successfully.`
                : `Full payment of $${totalPaidAmount.toFixed(2)} completed successfully.`;
              
              notifications.show({
                title: '✅ Payment Successful!',
                message: message,
                color: 'green',
                autoClose: 8000,
              });

              // Store cart data before clearing
              setCompletedOrderCart([...cart]);

              // Clear all cart-related localStorage items
              localStorage.removeItem("cart");
              localStorage.removeItem("cart_wetDrySelections");
              localStorage.removeItem("cart_duration");
              localStorage.removeItem("cart_surface");
              localStorage.removeItem("cart_deliveryTime");
              localStorage.removeItem("cart_location");
              localStorage.removeItem("cart_giftCardValues");
              setCart([]);
            } else {
              throw new Error("Failed to create booking for gift card order");
            }
          } catch (giftCardBookingError) {
            console.error('❌ Error creating gift card booking:', giftCardBookingError);
            throw giftCardBookingError;
          }
        } else {
          throw new Error("No pending booking ID found");
        }
      }
    } catch (error) {
      console.error("Payment processing error:", error);
      notifications.show({
        title: '❌ Payment Error',
        message: 'There was an error processing your payment. Please try again.',
        color: 'red',
        autoClose: 8000,
      });
    } finally {
      setProcessingPayment(false);
    }
  };

  const onPayPalAuthorizationApprove = async (data: any, actions: any) => {
    if (!pendingBookingId) {
      setAuthorizationHoldError('Booking ID is missing. Please contact support.');
      return;
    }

    setProcessingAuthorizationHold(true);
    setAuthorizationHoldError(null);

    try {
      const authorizationDetails = await actions.order.authorize();
      const bookingToUpdate = await loadBookingData(pendingBookingId);

      if (!bookingToUpdate) {
        throw new Error('Could not load booking to save authorization hold');
      }

      const authorizationHold = await saveApprovedAuthorizationHold(
        bookingToUpdate,
        authorizationDetails.id || data.orderID,
        authorizationDetails
      );

      setAuthorizationHoldCompleted(true);
      setAuthorizationHoldRequired(false);

      notifications.show({
        title: 'Authorization Hold Placed',
        message: `$${authorizationHold.amount.toFixed(2)} hold has been authorized. You can now complete your booking payment.`,
        color: 'green',
        autoClose: 8000,
      });
    } catch (error: any) {
      console.error('Authorization hold error:', error);
      setAuthorizationHoldError(error?.message || 'There was an error placing the authorization hold.');
      notifications.show({
        title: 'Authorization Hold Error',
        message: error?.message || 'There was an error placing the authorization hold. Please try again.',
        color: 'red',
        autoClose: 10000,
      });
    } finally {
      setProcessingAuthorizationHold(false);
    }
  };

  const renderPrePaymentAuthorizationHold = () => (
    <div style={{
      backgroundColor: 'white',
      padding: '2rem',
      borderRadius: '8px',
      marginBottom: '2rem',
      boxShadow: '0 2px 4px rgba(0,0,0,0.1)',
      textAlign: 'center'
    }}>
      <h2 style={{ marginBottom: '1rem', color: '#333' }}>Refundable Authorization Hold</h2>
      <p style={{ fontSize: '1.05rem', marginBottom: '1rem', color: '#333' }}>
        Please authorize a separate refundable $50 hold for the rental before completing your booking payment.
      </p>
      <p style={{ fontSize: '0.95rem', marginBottom: '1.5rem', color: '#666' }}>
        This is not charged now. After the hold is authorized, your booking payment options will appear.
      </p>

      {authorizationHoldError && (
        <div style={{
          padding: '1rem',
          backgroundColor: '#f8d7da',
          border: '1px solid #f5c6cb',
          borderRadius: '4px',
          color: '#721c24',
          marginBottom: '1rem'
        }}>
          {authorizationHoldError}
        </div>
      )}

      <div style={{
        width: '100%',
        maxWidth: '500px',
        margin: '0 auto'
      }}>
        <PayPalScriptProvider key={`authorization-hold-${pendingBookingId}`} options={{
          clientId: "AWT5np0jyr8BIdzyJvoWm0X9158l2F0l0rPjE6q925D5VnZVix4uwDRSivBe8Vs4sjCO8Hu-io5mSxM0",
          currency: "USD",
          intent: "authorize",
          dataNamespace: "paypalAuthHold",
          components: "buttons,funding-eligibility",
          "enable-funding": "card,paylater,venmo",
          "disable-funding": ""
        }}>
          <PayPalButtons
            style={{
              layout: "vertical",
              color: "black",
              shape: "rect",
              label: "pay",
              height: 45,
              tagline: false
            }}
            fundingSource="card"
            createOrder={createPayPalAuthorizationOrder}
            onApprove={onPayPalAuthorizationApprove}
            onError={onPayPalError}
            disabled={processingAuthorizationHold}
            forceReRender={[pendingBookingId]}
          />
          <PayPalButtons
            style={{
              layout: "vertical",
              color: "gold",
              shape: "rect",
              label: "paypal",
              height: 45,
              tagline: false
            }}
            fundingSource="paypal"
            createOrder={createPayPalAuthorizationOrder}
            onApprove={onPayPalAuthorizationApprove}
            onError={onPayPalError}
            disabled={processingAuthorizationHold}
            forceReRender={[pendingBookingId]}
          />
        </PayPalScriptProvider>
      </div>
    </div>
  );

  const onPayPalError = (err: any) => {
    console.error("PayPal error:", err);
    notifications.show({
      title: '❌ Payment Error',
      message: 'There was an error with PayPal. Please try again.',
      color: 'red',
      autoClose: 8000,
    });
  };

  // Update booking status in database (legacy function for old contracts table)
  const updateLegacyBookingStatus = async (contractId: string, status: 'deferred' | 'pending' | 'confirmed' | 'completed' | 'cancelled', paymentId?: string): Promise<string | null> => {
    try {
      const database = getDatabase();
      const contractRef = ref(database, `contracts/${contractId}`);
      
      const updateData: any = {
        status: status,
        updatedAt: new Date().toISOString()
      };
      
      if (paymentId) {
        updateData.paymentId = paymentId;
        updateData.paidAt = new Date().toISOString();
      }
      
      if (status === 'cancelled') {
        updateData.cancelledAt = new Date().toISOString();
      }
      
      await set(contractRef, {
        ...contractMetadata,
        ...updateData
      });
      
      // Debug log removed
      return contractId;
    } catch (error) {
      console.error("Error updating booking status:", error);
      return null;
    }
  };

  // Update booking status with deposit information (legacy function)
  const updateLegacyBookingStatusWithDeposit = async (contractId: string, status: 'deferred' | 'pending' | 'confirmed' | 'completed' | 'cancelled', paymentId?: string, depositAmount?: number): Promise<string | null> => {
    try {
      const database = getDatabase();
      const contractRef = ref(database, `contracts/${contractId}`);
      
      const updateData: any = {
        status: status,
        updatedAt: new Date().toISOString()
      };
      
      if (paymentId) {
        updateData.paymentId = paymentId;
        updateData.paidAt = new Date().toISOString();
      }
      
      if (depositAmount !== undefined) {
        updateData.deposit = depositAmount;
      }
      
      if (status === 'cancelled') {
        updateData.cancelledAt = new Date().toISOString();
      }
      
      await set(contractRef, {
        ...contractMetadata,
        ...updateData
      });
      
      // Debug log removed
      return contractId;
    } catch (error) {
      console.error("Error updating booking status:", error);
      return null;
    }
  };

  // Save contract metadata with deposit information (legacy function)
  const saveContractMetadataWithDeposit = async (status: 'deferred' | 'pending' | 'confirmed' = 'confirmed', depositAmount: number = 0): Promise<string | null> => {
    if (!user || !allSectionsInitialed() || !typedSignature.trim() || !customerInitials.trim()) {
      console.error("Missing required contract data");
      return null;
    }

    try {
      // Fetch user profile data to get firstName and lastName
      const userDocRef = doc(firestore, "users", user.uid);
      const userDoc = await getDoc(userDocRef);
      const userData = userDoc.data();
      
      // Extract firstName and lastName, with fallbacks
      let firstName = userData?.firstName || "";
      let lastName = userData?.lastName || "";
      let fullName = userData?.name || user.displayName || "";
      
      // If we don't have firstName/lastName but have a full name, split it
      if (!firstName && !lastName && fullName) {
        const nameParts = fullName.split(' ');
        firstName = nameParts[0] || "";
        lastName = nameParts.slice(1).join(' ') || "";
      }
      
      // If we have firstName/lastName but no full name, combine them
      if ((firstName || lastName) && !fullName) {
        fullName = `${firstName} ${lastName}`.trim();
      }

      const database = getDatabase();
      const contractsRef = ref(database, 'contracts');
      const newContractRef = push(contractsRef);
      
      const contractMetadata: ContractMetadata = {
        contractId: newContractRef.key || `contract_${user.uid}_${Date.now()}`,
        userId: user.uid,
        status: status,
        deposit: depositAmount, // Set the deposit amount
        customerInfo: {
          firstName,
          lastName,
          name: fullName,
          email: user.email || ""
        },
        orderDetails: {
          eventDate: `${calendarDateRange[0]?.toLocaleDateString()} - ${calendarDateRange[1]?.toLocaleDateString()}`,
          duration: cartSettings.duration,
          deliveryAddress: deliveryAddress,
          surface: cartSettings.surface,
          deliveryTime: cartSettings.deliveryTime,
          items: [
            ...cart.map(item => ({
              name: item.name,
              quantity: item.quantity,
              price: item.isGiftCard ? getGiftCardCartValue(item) : item.price,
              ...(item.isGiftCard && { isGiftCard: true, giftCardValue: getGiftCardCartValue(item) })
            })),
            ...Object.entries(lastMinuteAdditions)
              .filter(([_, quantity]) => quantity > 0)
              .map(([itemName, quantity]) => {
                const item = partyEssentials.find(p => p.name === itemName);
                const isWeekend = calendarDateRange[0] && (calendarDateRange[0].getDay() === 0 || calendarDateRange[0].getDay() === 6);
                const price = item ? (isWeekend ? item.weekendPrice : item.weekdayPrice) : 0;
                return { name: itemName, quantity, price };
              })
          ],
          totalAmount: total,
          ...(tipAmount > 0 && { tip: tipAmount }),
          // Include event notes if provided
          ...(eventNotes && eventNotes.trim() !== '' && { notes: eventNotes })
        },
        agreementSections: contractSections,
        signature: {
          signatureData: typedSignature,
          signedAt: new Date().toISOString(),
          signatureMethod: 'typed'
        },
        contractDate: new Date().toLocaleDateString(),
        initials: customerInitials
      };

      await set(newContractRef, contractMetadata);
      setContractMetadata(contractMetadata);
      
      // Debug log removed
      return contractMetadata.contractId;
    } catch (error) {
      console.error("Error saving contract metadata:", error);
      throw error;
    }
  };

  // Handle booking cancellation
  const handleCancelBooking = async () => {
    if (!pendingBookingId) {
      alert("No booking found to cancel.");
      return;
    }

    const confirmCancel = window.confirm(
      "Are you sure you want to cancel your booking? This action cannot be undone."
    );

    if (!confirmCancel) return;

    try {
      const cancelled = await updateBookingStatus(pendingBookingId, 'cancelled');
      if (cancelled) {
        notifications.show({
          title: '❌ Booking Cancelled',
          message: 'Your booking has been cancelled successfully.',
          color: 'red',
          autoClose: 5000,
        });
        
        // Redirect to home page after cancellation
        setTimeout(() => {
          navigate('/');
        }, 2000);
      } else {
        alert("Error cancelling booking. Please try again.");
      }
    } catch (error) {
      console.error("Error cancelling booking:", error);
      alert("Error cancelling booking. Please try again.");
    }
  };

  // Save signed contract to database
  // Save contract metadata to Firebase Realtime Database
  // New function to save booking and contract data separately
  const saveBookingAndContract = async (
    bookingStatus: 'deferred' | 'pending' | 'confirmed' = 'confirmed',
    paymentType: 'full' | 'deposit' = 'full',
    depositAmount: number = 0,
    paypalOrderId?: string,
    paypalCaptureId?: string,
    paypalTransactionId?: string,
    contractInfo?: { sections: any[], signature: string, initials: string }
  ): Promise<{orderID: string, contractID: string} | null> => {

    const onlyGiftCards = cart.every(item => item.isGiftCard || item.isMembership);
    if (!user) {
      console.error("Missing user for booking creation");
      return null;
    }
    // Contract validation only needed if not gift cards and contract data provided
    if (!onlyGiftCards && !contractInfo) {
      console.error("Missing required contract data for non-gift-card order");
      return null;
    }

    try {
      // Fetch user profile data to get firstName and lastName
      const userDocRef = doc(firestore, "users", user.uid);
      const userDoc = await getDoc(userDocRef);
      const userData = userDoc.data();
      
      // Extract firstName and lastName, with fallbacks
      let firstName = userData?.firstName || "";
      let lastName = userData?.lastName || "";
      let fullName = userData?.name || user.displayName || "";
      let phone = userData?.phone || userData?.phoneNumber || "";
      
      // If we don't have firstName/lastName but have a full name, split it
      if (!firstName && !lastName && fullName) {
        const nameParts = fullName.split(' ');
        firstName = nameParts[0] || "";
        lastName = nameParts.slice(1).join(' ') || "";
      }
      
      // If we have firstName/lastName but no full name, combine them
      if ((firstName || lastName) && !fullName) {
        fullName = `${firstName} ${lastName}`.trim();
      }

      // Generate unique IDs
      const orderID = generateOrderID();
      const contractID = generateContractID();

      // Calculate event start and end times (only for rental orders, not gift cards)
      let eventStart: string | undefined;
      let eventEnd: string | undefined;
      
      if (!onlyGiftCards && calendarDateRange[0] && cartSettings.deliveryTime && cartSettings.duration) {
        const startTime = calculateEventStart(calendarDateRange[0], cartSettings.deliveryTime);
        const endTime = calculateEventEnd(startTime, cartSettings.duration);
        eventStart = startTime.toISOString();
        eventEnd = endTime.toISOString();
      }

      // Calculate adjustment totals for order
      const totalTax = salesTax;
      const totalEventStart = timeAdj;
      const totalEventDuration = pickupFee;
      const totalSurface = surfaceAdj;
      const totalDelivery = deliveryCost;

      // Calculate per-item share of distributed costs (for items that aren't gift cards)
      const nonGiftCardItemCount = cart.filter(item => !item.isGiftCard && !item.isMembership).length + 
        Object.values(lastMinuteAdditions).filter(qty => qty > 0).length;
      
      const eventStartPerItem = nonGiftCardItemCount > 0 ? totalEventStart / nonGiftCardItemCount : 0;
      const surfacePerItem = nonGiftCardItemCount > 0 ? totalSurface / nonGiftCardItemCount : 0;

      // Calculate discount multiplier for proportional discounts (e.g., sunday10)
      const discountMultiplier = discountCalculation?.appliedDiscount === 'sunday10' ? 0.9 : 1.0;

      // Prepare booking data
      const bookingData: BookingData = {
        orderID,
        customerID: user.uid,
        status: bookingStatus,
        customerInfo: {
          firstName,
          lastName,
          name: fullName,
          email: user.email || "",
          phone: phone
        },
        orderDetails: {
          // For gift card-only orders, provide default values for required rental fields
          eventDate: onlyGiftCards ? 'N/A - Gift Card Purchase' : `${calendarDateRange[0]?.toLocaleDateString()} - ${calendarDateRange[1]?.toLocaleDateString()}`,
          duration: onlyGiftCards ? 'N/A' : (cartSettings.duration || 'N/A'),
          deliveryAddress: onlyGiftCards ? 'N/A - Digital Purchase' : (deliveryAddress || 'N/A'),
          location: onlyGiftCards ? 'N/A' : (cartSettings.location || 'N/A'),
          surface: onlyGiftCards ? 'N/A' : (cartSettings.surface || 'N/A'),
          deliveryTime: onlyGiftCards ? 'N/A' : (cartSettings.deliveryTime || 'N/A'),
          ...(eventStart && { eventStart }),
          ...(eventEnd && { eventEnd }),
          items: [
            ...cart.map((item, index) => {
              const basePrice = item.isGiftCard ? getGiftCardCartValue(item) : item.price;
              
              // Check if this item is the free item (for freeGame discount)
              const isFreeItem = discountCalculation?.appliedDiscount === 'freeGame' && 
                                item.id === discountCalculation?.freeItemId;
              
              // For gift cards and memberships, no adjustments
              if (item.isGiftCard || item.isMembership) {
                return {
                  name: item.name,
                  quantity: item.quantity,
                  price: basePrice,
                  ...(item.isGiftCard && { isGiftCard: true, giftCardValue: basePrice }),
                  captureIds: [], // Will be populated when payment is made
                  ...(isFreeItem && { discountApplied: 'Free item' })
                };
              }
              
              // Calculate adjusted price for non-gift-card items
              let itemSubtotal = basePrice * durationMultiplier;
              
              // Add wet surcharge if applicable
              const supportsWetDry = item.wetDry === "Wet/Dry";
              if (supportsWetDry && cartSettings.wetDrySelections?.[index] === "Wet") {
                itemSubtotal += 50;
              }
              
              // Add per-item distributed costs
              itemSubtotal += eventStartPerItem;
              itemSubtotal += surfacePerItem;
              
              // Apply proportional discount (e.g., sunday10 = 10% off)
              if (discountCalculation?.appliedDiscount === 'sunday10') {
                itemSubtotal = itemSubtotal * discountMultiplier;
              }
              
              // Add sales tax to this item's subtotal (after discount)
              const itemTax = itemSubtotal * 0.08;
              let adjustedPrice = itemSubtotal + itemTax;
              
              // For free item, set adjusted price to 0
              if (isFreeItem) {
                adjustedPrice = 0;
              }
              
              return {
                name: item.name,
                quantity: item.quantity,
                price: basePrice,
                adjustedPrice: parseFloat(adjustedPrice.toFixed(2)),
                captureIds: [], // Will be populated when payment is made
                ...(isFreeItem && { discountApplied: 'Free item' }),
                ...(discountCalculation?.appliedDiscount === 'sunday10' && !isFreeItem && { discountApplied: '10% Sunday discount' })
              };
            }),
            ...Object.entries(lastMinuteAdditions)
              .filter(([_, quantity]) => quantity > 0)
              .map(([itemName, quantity]) => {
                const item = partyEssentials.find(p => p.name === itemName);
                const isWeekend = calendarDateRange[0] && (calendarDateRange[0].getDay() === 0 || calendarDateRange[0].getDay() === 6);
                const basePrice = item ? (isWeekend ? item.weekendPrice : item.weekdayPrice) : 0;
                
                // Calculate adjusted price for party essentials
                let itemSubtotal = basePrice * durationMultiplier;
                
                // Add per-item distributed costs
                itemSubtotal += eventStartPerItem;
                itemSubtotal += surfacePerItem;
                
                // Apply proportional discount (e.g., sunday10 = 10% off)
                if (discountCalculation?.appliedDiscount === 'sunday10') {
                  itemSubtotal = itemSubtotal * discountMultiplier;
                }
                
                // Add sales tax to this item's subtotal (after discount)
                const itemTax = itemSubtotal * 0.08;
                const adjustedPrice = itemSubtotal + itemTax;
                
                return {
                  name: itemName,
                  quantity,
                  price: basePrice,
                  adjustedPrice: parseFloat(adjustedPrice.toFixed(2)),
                  captureIds: [], // Will be populated when payment is made
                  ...(discountCalculation?.appliedDiscount === 'sunday10' && { discountApplied: '10% Sunday discount' })
                };
              }),
            // Add BOGO gift cards if applicable
            ...(discountCalculation?.appliedDiscount === 'bogoGiftCard' && discountCalculation?.addedGiftCards ? 
              discountCalculation.addedGiftCards.map((giftCard: any) => ({
                name: `${giftCard.name} (BOGO Free)`,
                quantity: 1,
                price: giftCard.giftCardValue || giftCard.price || 0,
                adjustedPrice: 0,
                captureIds: [],
                discountApplied: 'BOGO Gift Card - Free'
              })) : []
            )
          ],
          totalAmount: total,
          adjustmentTax: parseFloat(totalTax.toFixed(2)),
          adjustmentEventStart: parseFloat(totalEventStart.toFixed(2)),
          adjustmentEventDuration: parseFloat(totalEventDuration.toFixed(2)),
          adjustmentSurface: parseFloat(totalSurface.toFixed(2)),
          adjustmentDelivery: parseFloat(totalDelivery.toFixed(2)),
          ...(rentalRateAdjustment > 0 && { 
            adjustmentRates: parseFloat(rentalRateAdjustment.toFixed(2)),
            appliedRatesBreakdown: rateBreakdown.map(rate => ({
              name: rate.name,
              amount: parseFloat(rate.amount.toFixed(2))
            }))
          }),
          ...(tipAmount > 0 && { tip: tipAmount }),
          // Store discount information (homepage discounts OR promo codes)
          ...((discountCalculation?.hasValidDiscount && (discountCalculation?.discountAmount > 0 || isBogoGiftCardActive)) || (appliedPromoCode && promoDiscountAmount > 0)) && {
            discount: appliedPromoCode ? {
              type: 'promoCode',
              code: appliedPromoCode.code,
              id: appliedPromoCode.id,
              amount: parseFloat(promoDiscountAmount.toFixed(2)),
              description: appliedPromoCode.description || `Promo code: ${appliedPromoCode.code}`,
              promoType: appliedPromoCode.type,
              promoValue: appliedPromoCode.value
            } : {
              type: discountCalculation.appliedDiscount,
              amount: parseFloat(discountCalculation.discountAmount.toFixed(2)),
              description: 
                discountCalculation.appliedDiscount === 'sunday10' ? 'Sunday 10% Off' :
                discountCalculation.appliedDiscount === 'freeGame' ? 'Free Game' :
                discountCalculation.appliedDiscount === 'bogoGiftCard' ? 'BOGO Gift Card' :
                'Discount Applied',
              ...(discountCalculation.freeItemId && { freeItemId: discountCalculation.freeItemId }),
              ...(discountCalculation.addedGiftCards && discountCalculation.addedGiftCards.length > 0 && { 
                addedGiftCards: discountCalculation.addedGiftCards 
              })
            }
          },
          // Include event notes if provided
          ...(eventNotes && eventNotes.trim() !== '' && { notes: eventNotes })
        },
        paymentDetails: {
          totalAmount: total,
          depositAmount: depositAmount,
          remainingBalance: total - depositAmount,
          paymentType: paymentType,
          tip: tipAmount,
          ...(paypalOrderId && { paypalOrderId }),
          ...(paypalCaptureId && { paypalCaptureId }),
          ...(paypalTransactionId && { paypalTransactionId }),
          paymentStatus: bookingStatus === 'confirmed' ? 'completed' : 'pending',
          ...(bookingStatus === 'confirmed' && { paymentDate: new Date().toISOString() }),
          // Include discount information in payment details (homepage discounts OR promo codes)
          ...((discountCalculation?.hasValidDiscount && (discountCalculation?.discountAmount > 0 || isBogoGiftCardActive)) || (appliedPromoCode && promoDiscountAmount > 0)) && {
            discount: appliedPromoCode ? {
              type: 'promoCode',
              code: appliedPromoCode.code,
              id: appliedPromoCode.id,
              amount: parseFloat(promoDiscountAmount.toFixed(2)),
              originalAmountBeforeDiscount: parseFloat((subtotalBeforeDiscount + salesTax + deliveryCost + tipAmount).toFixed(2))
            } : {
              type: discountCalculation.appliedDiscount,
              amount: parseFloat(discountCalculation.discountAmount.toFixed(2)),
              originalAmountBeforeDiscount: parseFloat((subtotalBeforeDiscount + salesTax + deliveryCost + tipAmount).toFixed(2))
            }
          },
          // Include gift card payment information
          ...(appliedGiftCard && appliedGiftCard.appliedAmount > 0 && {
            giftCardPayment: {
              code: appliedGiftCard.code,
              amountApplied: parseFloat(appliedGiftCard.appliedAmount.toFixed(2)),
              originalBalance: appliedGiftCard.balance,
              appliedAt: new Date().toISOString()
            }
          })
        },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      let bookingSaved = false;
      let contractSaved = false;

      // If only gift cards, skip contract saving
      if (onlyGiftCards) {
        console.log('💾 Saving gift card-only booking:', {
          orderID: bookingData.orderID,
          customerID: bookingData.customerID,
          status: bookingData.status,
          totalAmount: bookingData.paymentDetails.totalAmount,
          itemCount: bookingData.orderDetails.items.length,
          eventDate: bookingData.orderDetails.eventDate,
          deliveryAddress: bookingData.orderDetails.deliveryAddress
        });
        bookingSaved = await saveBookingData(bookingData);
        console.log(`💾 Booking save result: ${bookingSaved ? '✅ SUCCESS' : '❌ FAILED'}`);
        contractSaved = true;
      } else {
        // Prepare contract data
        const contractData: ContractData = {
          contractID,
          orderID,
          customerID: user.uid,
          agreementSections: contractInfo?.sections || [],
          signature: {
            signatureData: contractInfo?.signature || '',
            signedAt: new Date().toISOString()
          },
          contractDate: new Date().toLocaleDateString(),
          initials: contractInfo?.initials || '',
          contractStatus: 'signed'
        };
        bookingSaved = await saveBookingData(bookingData);
        contractSaved = await saveContractData(contractData);
      }

      if (bookingSaved && contractSaved) {
        // Debug log removed
        
        // Use intelligent deferred booking strategy
        const deferredStrategy = getDeferredBookingStrategy();
        // Debug log removed
        
        if (deferredStrategy.strategy === 'partial') {
          // Partial processing: Complete gift cards/memberships, defer rental items
          // Debug log removed
          
          const partialTotals = calculatePartialTotals();
          
          // Update booking with partial status and notes
          const partialDeferred = await deferBooking(
            orderID, 
            `Partial booking: Gift cards/memberships processed ($${partialTotals.processableTotal.toFixed(2)}), rental items deferred due to same-day booking rules`
          );
          
          if (partialDeferred) {
            // Debug log removed
            notifications.show({
              title: '✨ Partial Order Complete',
              message: `Gift cards and memberships processed! Call (803) 221-0466 to confirm your rental items.`,
              color: 'blue',
              autoClose: 10000,
            });
          }
          
        } else if (deferredStrategy.strategy === 'deferred') {
          // Full deferral for rental-only carts
          // Debug log removed
          
          const deferred = await deferBooking(orderID, deferredStrategy.reason);
          if (deferred) {
            // Debug log removed
            notifications.show({
              title: '📞 Booking Deferred',
              message: 'Since your event is within 2 days, we\'ll contact you to confirm details.',
              color: 'orange',
              autoClose: 8000,
            });
          }
          
        } else {
          // Normal processing - no deferral needed
          // Debug log removed
        }
        
        return { orderID, contractID };
      } else {
        console.error("Failed to save booking or contract data");
        return null;
      }
      
    } catch (error) {
      console.error("Error saving booking and contract:", error);
      return null;
    }
  };

  const saveContractMetadata = async (status: 'deferred' | 'pending' | 'confirmed' = 'confirmed'): Promise<string | null> => {
    if (!user || !allSectionsInitialed() || !typedSignature.trim() || !customerInitials.trim()) {
      console.error("Missing required contract data");
      return null;
    }

    try {
      // Fetch user profile data to get firstName and lastName
      const userDocRef = doc(firestore, "users", user.uid);
      const userDoc = await getDoc(userDocRef);
      const userData = userDoc.data();
      
      // Extract firstName and lastName, with fallbacks
      let firstName = userData?.firstName || "";
      let lastName = userData?.lastName || "";
      let fullName = userData?.name || user.displayName || "";
      
      // If we don't have firstName/lastName but have a full name, split it
      if (!firstName && !lastName && fullName) {
        const nameParts = fullName.split(' ');
        firstName = nameParts[0] || "";
        lastName = nameParts.slice(1).join(' ') || "";
      }
      
      // If we have firstName/lastName but no full name, combine them
      if ((firstName || lastName) && !fullName) {
        fullName = `${firstName} ${lastName}`.trim();
      }

      const database = getDatabase();
      const contractsRef = ref(database, 'contracts');
      const newContractRef = push(contractsRef);

      console.log('Current eventNotes state:', eventNotes);
      
      const contractMetadata: ContractMetadata = {
        contractId: newContractRef.key || `contract_${user.uid}_${Date.now()}`,
        userId: user.uid,
        status: status, // Add booking status
        deposit: 0, // Default deposit amount (will be updated when payment is made)
        customerInfo: {
          firstName,
          lastName,
          name: fullName,
          email: user.email || ""
        },
        orderDetails: {
          eventDate: `${calendarDateRange[0]?.toLocaleDateString()} - ${calendarDateRange[1]?.toLocaleDateString()}`,
          duration: cartSettings.duration,
          deliveryAddress: deliveryAddress,
          location: cartSettings.location,
          surface: cartSettings.surface,
          deliveryTime: cartSettings.deliveryTime,
          items: [
            ...cart.map(item => ({
              name: item.name,
              quantity: item.quantity,
              price: item.isGiftCard ? getGiftCardCartValue(item) : item.price,
              ...(item.isGiftCard && { isGiftCard: true, giftCardValue: getGiftCardCartValue(item) })
            })),
            ...Object.entries(lastMinuteAdditions)
              .filter(([_, quantity]) => quantity > 0)
              .map(([itemName, quantity]) => {
                const item = partyEssentials.find(p => p.name === itemName);
                const isWeekend = calendarDateRange[0] && (calendarDateRange[0].getDay() === 0 || calendarDateRange[0].getDay() === 6);
                const price = item ? (isWeekend ? item.weekendPrice : item.weekdayPrice) : 0;
                return { name: itemName, quantity, price };
              })
          ],
          totalAmount: total,
          ...(tipAmount > 0 && { tip: tipAmount }),

          // Include event notes if provided
          ...(eventNotes && eventNotes.trim() !== '' && { notes: eventNotes })
        },
        agreementSections: contractSections,
        signature: {
          signatureData: typedSignature,
          signedAt: new Date().toISOString(),
          signatureMethod: 'typed'
        },
        contractDate: new Date().toLocaleDateString(),
        initials: customerInitials
      };

      await set(newContractRef, contractMetadata);
      setContractMetadata(contractMetadata);
      
      // Debug log removed
      return contractMetadata.contractId;
    } catch (error) {
      console.error("Error saving contract metadata:", error);
      throw error;
    }
  };

  if (loading || loadingBookingFromUrl) {
    return (
      <div style={{ 
        display: 'flex', 
        justifyContent: 'center', 
        alignItems: 'center', 
        height: '100vh',
        fontSize: '1.5rem'
      }}>
        {loadingBookingFromUrl ? 'Loading your booking...' : 'Loading checkout...'}
      </div>
    );
  }

  // If cart is empty and no completed order and not a membership checkout, redirect back to home
  // BUT allow deferred bookings (with pendingBookingId) to proceed even with empty cart
  if (cart.length === 0 && completedOrderCart.length === 0 && !isMembershipCheckout && !pendingBookingId && !bookingLoadedFromUrl && !loadingBookingFromUrl) {
    return (
      <div style={{ 
        display: 'flex', 
        flexDirection: 'column',
        justifyContent: 'center', 
        alignItems: 'center', 
        height: '100vh',
        gap: '1rem'
      }}>
        <h2>Your cart is empty</h2>
        <button id="btn-continue-shopping" onClick={() => navigate("/home")}>
          Continue Shopping
        </button>
      </div>
    );
  }

  return (
    <>
      <MantineProvider>
        <Notifications position="top-right" />
        {/* Dev Tools - Hidden for mobile testing */}
        {/* <LocalStorageDebugger /> */}
        
        {/* Conditional rendering for membership checkout */}
        {isMembershipCheckout ? (
          <>
            <RouterNav
              categories={categories}
              onCategoryChange={() => {}} 
              hideNavbarDropdown={true}
              hideMobileSidebar={true}
              userName={user?.displayName || undefined}
              isLoggedIn={!!user}
            />
            <div className="membership-checkout-wrapper">
              <MembershipCheckout onSuccess={() => navigate('/profile')} />
            </div>
          </>
        ) : (
          <>
            <RouterNav
              categories={categories}
              onCategoryChange={() => {}} // No-op on checkout page since we don't filter products here
              hideNavbarDropdown={true} // Hide the navbar category dropdown
              hideMobileSidebar={true} // Hide mobile menu toggle on checkout page
              walletBalance={userWallet?.balance || 0}
              userName={user?.displayName || undefined}
              isLoggedIn={!!user}
              cartCount={cart.reduce((sum: number, item: CartItem) => sum + item.quantity, 0)}
              cartSubtotal={subtotal} // Use discounted subtotal
              selectedDates={calendarDateRange}
              onNavClick={(type: string) => {
                if (type === "Calendar") {
                  // Save current state and navigate to home with calendar open
                  navigate('/home?openCalendar=true');
                } else if (type === "Cart") {
                  // Cart is non-clickable on checkout page - do nothing
                  return;
                }
              }}
              hideCartIcon={false} // Show cart icon but make it non-clickable
            searchBarComponent={
            <SearchBar
              inflateables={inflateables}
              categories={categories}
              onCategorySelect={(category) => {
                // Navigate to home page with category parameter
                navigate(`/home?category=${encodeURIComponent(category)}`);
              }}
              onInflateableSelect={(product) => {
                // Navigate to home page with product parameter
                navigate(`/home?product=${encodeURIComponent(product.name)}`);
              }}
              focusCarousel={() => {
                // Navigate to home page and focus on carousel
                navigate('/home?focus=carousel');
              }}
            />
          }
            />
      <div className="checkout-container">
     

      {/* Deferred Booking Special Handling */}
      {pendingBookingId && isDeferredBooking && (
        <div style={{
          backgroundColor: '#fff3cd',
          border: '2px solid #ffc107',
          borderRadius: '12px',
          padding: '2rem',
          marginBottom: '2rem',
          textAlign: 'center',
          boxShadow: '0 4px 8px rgba(0,0,0,0.1)'
        }}>
          <h2 style={{ color: '#856404', marginBottom: '1rem', fontSize: '1.5rem' }}>
            ⏰ Same-Day Booking Requires Phone Call
          </h2>
          <p style={{ color: '#856404', marginBottom: '1.5rem', fontSize: '1.1rem', lineHeight: '1.5' }}>
            This booking was deferred because it's for today and requires at least 2 hours advance notice. 
            To complete your booking, please call us directly.
          </p>
          
          <div style={{
            backgroundColor: '#fff',
            border: '2px solid #28a745',
            borderRadius: '8px',
            padding: '1.5rem',
            marginBottom: '2rem',
            fontSize: '1.2rem'
          }}>
            <strong style={{ color: '#155724', fontSize: '1.4rem' }}>📞 Call us at: (803) 221-0466</strong>
            <br />
            <span style={{ color: '#155724', fontSize: '1rem' }}>
              Our team will help you complete your same-day booking
            </span>
          </div>
          
          <div style={{ 
            display: 'flex', 
            gap: '1rem', 
            justifyContent: 'center', 
            flexWrap: 'wrap',
            marginTop: '1.5rem'
          }}>
            <button
              onClick={async () => {
                if (pendingBookingId && confirm('Are you sure you want to delete this booking? This action cannot be undone.')) {
                  try {
                    // Show initial notification
                    notifications.show({
                      title: '🔄 Deleting Booking',
                      message: 'Deleting booking and updating availability...',
                      color: 'blue',
                      autoClose: false,
                      id: 'deleting-booking'
                    });
                    
                    // Delete the booking first
                    await updateBookingStatus(pendingBookingId, 'cancelled');
                    
                    // Clear the booking state
                    setPendingBookingId('');
                    setIsDeferredBooking(false);
                    localStorage.removeItem('resumeBookingId');
                    
                    // Update notification and refresh
                    notifications.update({
                      id: 'deleting-booking',
                      title: '✅ Booking Deleted',
                      message: 'Booking deleted and availability updated. Refreshing...',
                      color: 'green',
                      autoClose: 1000,
                    });
                    
                    // Refresh page after availability update
                    setTimeout(() => {
                      window.location.reload();
                    }, 1000);
                    
                  } catch (error) {
                    console.error('Error deleting booking:', error);
                    
                    // Clear state even if deletion failed
                    setPendingBookingId('');
                    setIsDeferredBooking(false);
                    localStorage.removeItem('resumeBookingId');
                    
                    notifications.update({
                      id: 'deleting-booking',
                      title: '⚠️ Deletion Error',
                      message: 'Booking state cleared locally. Refreshing...',
                      color: 'orange',
                      autoClose: 1000,
                    });
                    
                    setTimeout(() => {
                      window.location.reload();
                    }, 1000);
                  }
                }
              }}
              style={{
                backgroundColor: '#dc3545',
                color: 'white',
                border: 'none',
                padding: '1rem 2rem',
                borderRadius: '8px',
                cursor: 'pointer',
                fontSize: '1rem',
                fontWeight: 'bold'
              }}
            >
              🗑️ Delete This Booking
            </button>
            
            <button
              onClick={() => navigate('/')}
              style={{
                backgroundColor: '#6c757d',
                color: 'white',
                border: 'none',
                padding: '1rem 2rem',
                borderRadius: '8px',
                cursor: 'pointer',
                fontSize: '1rem',
                fontWeight: 'bold'
              }}
            >
              📝 Start New Booking
            </button>
          </div>
        </div>
      )}

      {/* Progress Indicator - Only show for rental orders with multiple steps */}
      {(() => {
        const onlyGiftCards = cart.every(item => item.isGiftCard || item.isMembership);
        // Hide progress indicator for gift-card-only orders
        if (onlyGiftCards) return null;
        
        return (
          <div className="progress-indicator">
            <div className="progress-steps" data-current-step={(() => {
              const currentStepOrder = getStepOrder();
              return currentStepOrder.indexOf(currentStep);
            })()}>
              {(() => {
                const currentStepOrder = getStepOrder();
                return currentStepOrder.map((step, index) => {
                  const isCurrentOrPast = currentStepOrder.indexOf(currentStep) >= index;
                  const canGoBack = visitedSteps.has(step) && index < currentStepOrder.indexOf(currentStep);
                  
                  return (
                    <div 
                      key={step} 
                      className={`progress-step ${canGoBack ? 'clickable' : ''}`} 
                      data-step-index={index}
                      onClick={() => {
                        if (canGoBack) {
                          setCurrentStep(step);
                        }
                      }}
                      style={{
                        cursor: canGoBack ? 'pointer' : 'default'
                      }}
                    >
                      <span className={`progress-step-circle ${isCurrentOrPast ? 'active' : 'inactive'}`}>
                        {index + 1}
                      </span>
                      <label className={`progress-step-label ${isCurrentOrPast ? 'active' : 'inactive'}`}>
                        {stepTitles[step]}
                      </label>
                    </div>
                  );
                });
              })()}
            </div>
          </div>
        );
      })()}

      {/* Step Content */}
      {currentStep === 'cart-delivery' && (
      <div className="step-container">
        
        {/* Cart Items */}
        <div className="order-items">
          {getDisplayCart().map((item, idx) => {
            // Get max available quantity from database
            let maxAvailable = 10; // Default fallback
            
            if (isPartyEssentialProduct(item)) {
              maxAvailable = getAvailableQuantityForCartItem(item, idx);
            } else {
              // For regular inflateables, get quantity from database
              const inflateableData = inflateables.find(inf => inf.name === item.name);
              if (inflateableData && inflateableData.quantity) {
                maxAvailable = inflateableData.quantity;
              }
            }
            
            const showQuantityDropdown = maxAvailable > 1 || (isPartyEssentialProduct(item) && maxAvailable === 1);
            
            return (
            <div key={idx} className="order-item" style={{
              display: 'flex',
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              border: '1px solid #dee2e6',
              borderRadius: '8px',
              marginBottom: '1rem',
              backgroundColor: 'white',
              padding: '0.4rem'
            }}>
              {/* Left side: Image and Details */}
              <div style={{
                display: 'flex',
                flexDirection: 'row',
                flex: 1,
                alignItems: 'center',
                marginRight: '1rem'
              }} className="order-item-content-wrapper">
                {/* Product Image */}
                <img 
                  src={getProductImage(item.name)} 
                  alt={item.name}
                  className="order-item-image"
                  onError={(e) => {
                    // Fallback if image fails to load
                    e.currentTarget.src = 'https://storage.googleapis.com/pppro-b060e.firebasestorage.app/inflateables/default.webp';
                  }}
                  style={{
                    width: '150px',
                    maxWidth: '150px',
                    height: 'auto',
                    borderRadius: '8px',
                    flexShrink: 0,
                    marginRight: '1rem'
                  }}
                />
                
                {/* Product Details */}
                <div className="order-item-details" style={{ 
                  flex: '1'
                }}>
                  {/* Item Name and Price Row */}
                  <div style={{ 
                    display: 'flex', 
                    alignItems: 'center',
                    marginBottom: '0.75rem',
                    flexWrap: 'wrap'
                  }}>
                    <div className="order-item-name" style={{ 
                      fontSize: '1.2rem',
                      fontWeight: 'bold',
                      marginRight: '0.5rem'
                    }}>
                      {item.name}
                      {discountCalculation?.freeItemId === item.id && (
                        <span style={{
                          marginLeft: '0.5rem',
                          backgroundColor: '#4CAF50',
                          color: 'white',
                          padding: '2px 8px',
                          borderRadius: '4px',
                          fontSize: '0.8rem',
                          fontWeight: 'bold'
                        }}>
                          FREE
                        </span>
                      )}
                    </div>
                    <div className="order-item-price" style={{
                      fontSize: '1.2rem',
                      fontWeight: 'bold',
                      color: discountCalculation?.freeItemId === item.id ? '#4CAF50' : '#28a745'
                    }}>
                      {discountCalculation?.freeItemId === item.id ? (
                        <>
                          <span style={{ textDecoration: 'line-through', color: '#999', marginRight: '0.5rem' }}>
                            ${item.isGiftCard 
                              ? (getGiftCardCartValue(item) * item.quantity).toFixed(2)
                              : (getItemDisplayPrice(item, idx) * item.quantity).toFixed(2)
                            }
                          </span>
                          <span style={{ color: '#4CAF50' }}>$0.00</span>
                        </>
                      ) : (
                        <>
                          ${item.isGiftCard 
                            ? (getGiftCardCartValue(item) * item.quantity).toFixed(2)
                            : (getItemDisplayPrice(item, idx) * item.quantity).toFixed(2)
                          }
                        </>
                      )}
                    </div>
                  </div>
                  
                  {/* Quantity and Wet/Dry Row */}
                  <div style={{ 
                    display: 'flex', 
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    marginBottom: '0.75rem'
                  }}>
                    {/* Quantity Selector - only show if more than 1 available */}
                    {showQuantityDropdown && (
                      <div style={{ 
                        display: 'flex', 
                        alignItems: 'center',
                        marginRight: '1rem',
                        marginBottom: '0.5rem'
                      }}>
                        <label htmlFor={`order-quantity-${idx}`} style={{ fontWeight: '500', marginRight: '0.5rem' }}>Quantity:</label>
                        <select
                          id={`order-quantity-${idx}`}
                          value={isPartyEssentialProduct(item) && (item.quantity || 1) > maxAvailable ? '' : item.quantity || 1}
                          onChange={(e) => {
                            if (isPartyEssentialProduct(item)) {
                              const quantity = Number(e.target.value);
                              if (idx < cart.length) {
                                updateCartItemQuantity(idx, quantity);
                              } else {
                                handleAddLastMinuteItem(item.name, quantity);
                              }
                            } else {
                              // For non-party essentials, just update the cart directly
                              const updatedCart = [...cart];
                              updatedCart[idx] = { ...item, quantity: parseInt(e.target.value) };
                              setCart(updatedCart);
                              localStorage.setItem('cart', JSON.stringify(updatedCart));
                            }
                          }}
                          style={{
                            padding: '0.5rem',
                            borderRadius: '4px',
                            border: '1px solid #ddd',
                            fontSize: '1rem',
                            marginRight: '0.5rem',
                            minWidth: '150px'
                          }}
                        >
                          {isPartyEssentialProduct(item) && (item.quantity || 1) > maxAvailable && (
                            <option value="" disabled>Select a quantity</option>
                          )}
                          {isPartyEssentialProduct(item) ? (
                            (() => {
                              return Array.from({ length: maxAvailable }, (_, i) => i + 1).map(qty => (
                                <option key={qty} value={qty}>{qty}</option>
                              ));
                            })()
                          ) : (
                            Array.from({ length: maxAvailable }, (_, i) => i + 1).map(qty => (
                              <option key={qty} value={qty}>{qty}</option>
                            ))
                          )}
                        </select>
                        {isPartyEssentialProduct(item) && (
                          <span style={{ fontSize: '0.85rem', color: '#666' }}>
                            ({maxAvailable} available)
                          </span>
                        )}
                      </div>
                    )}
                    
                    {isPartyEssentialProduct(item) && maxAvailable === 0 && (
                      <span role="status">
                        {availabilityFailed ? (
                          <>Couldn’t check stock. <button type="button" onClick={() => setAvailabilityAttempt(attempt => attempt + 1)}>Retry</button></>
                        ) : loadingAvailability ? 'Checking availability…' : itemAvailability.has(item.name)
                          ? 'No stock available for these dates.'
                          : availabilityStart ? 'Stock information is unavailable for this item.' : 'Select event dates to check stock.'}
                      </span>
                    )}

                    {/* Wet/Dry Selector */}
                    {!item.isGiftCard && !item.isMembership && item.wetDry === "Wet/Dry" && (
                      <div style={{ 
                        display: 'flex', 
                        alignItems: 'center',
                        marginRight: '1rem',
                        marginBottom: '0.5rem'
                      }}>
                        <label style={{ fontWeight: '500', marginRight: '0.5rem' }}>Type:</label>
                        <select
                          value={cartSettings.wetDrySelections[idx] || 'Dry'}
                          onChange={(e) => cartSettings.updateWetDrySelection(idx, e.target.value as 'Wet' | 'Dry')}
                          style={{
                            padding: '0.5rem',
                            borderRadius: '4px',
                            border: '1px solid #ddd',
                            fontSize: '1rem'
                          }}
                        >
                          <option value="Dry">Dry</option>
                          <option value="Wet">Wet (+$50)</option>
                        </select>
                      </div>
                    )}
                    
                    {/* Gift Card Value */}
                    {item.isGiftCard && (
                      renderGiftCardValueInput(item, idx)
                    )}
                  </div>
                </div>
              </div>
              
              {/* Right side: Remove Button */}
              <button
                id={`btn-remove-item-${idx}`}
                className="btn-remove-item"
                onClick={() => removeItemFromCart(idx)}
                style={{
                  backgroundColor: '#dc3545',
                  color: 'white',
                  border: 'none',
                  padding: '0.75rem 1.25rem',
                  borderRadius: '4px',
                  cursor: 'pointer',
                  fontSize: '0.9rem',
                  flexShrink: 0,
                  alignSelf: 'center',
                  whiteSpace: 'nowrap',
                  marginRight: '2rem'
                }}
              >
                Remove
              </button>
              
              {/* Mobile-responsive styles */}
              <style>{`
                @media (max-width: 767px) {
                  .order-item {
                    -webkit-box-orient: vertical !important;
                    -webkit-box-direction: normal !important;
                    -webkit-flex-direction: column !important;
                    -ms-flex-direction: column !important;
                    flex-direction: column !important;
                    -webkit-box-align: stretch !important;
                    -webkit-align-items: stretch !important;
                    -ms-flex-align: stretch !important;
                    align-items: stretch !important;
                  }
                  
                  .order-item-content-wrapper {
                    -webkit-box-orient: vertical !important;
                    -webkit-box-direction: normal !important;
                    -webkit-flex-direction: column !important;
                    -ms-flex-direction: column !important;
                    flex-direction: column !important;
                    margin-right: 0 !important;
                  }
                  
                  .order-item-image {
                    width: 90% !important;
                    max-width: 500px !important;
                    margin: 0 auto 1rem auto !important;
                  }
                  
                  .btn-remove-item {
                    width: 100%;
                    margin-top: 0.5rem;
                  }
                }
              `}</style>
            </div>
            );
          })}
        </div>

        {/* Delivery Address Section - only show for inflatable orders */}
        {(() => {
          const hasInflateables = cart.some(item => !item.isGiftCard && !item.isMembership);
          return hasInflateables ? (
            <div className="delivery-input-section" style={{ marginTop: '2rem', marginBottom: '2rem' }}>
              <h3 style={{fontWeight:'bold'}}>Delivery Address</h3>
              <label style={{ display: 'block', marginBottom: '1rem' }}>
                <GooglePlacesAutocomplete
                  value={deliveryAddress}
                  onChange={handleAddressChange}
                  onPlaceSelected={handlePlaceSelected}
                  placeholder="Select delivery address..."
                  inputRef={addressInputRef}
                  style={{ 
                    width: '100%', 
                    padding: '0.75rem', 
                    fontSize: '1rem',
                    border: '1px solid #ddd',
                    borderRadius: '4px',
                    marginTop: '0.5rem'
                  }}
                />
              </label>
              
              <button
                id="btn-calculate-delivery"
                onClick={async () => {
                  await confirmAddress();
                }}
                disabled={calculatingDistance || !deliveryAddress.trim()}
                style={{
                  backgroundColor: calculatingDistance ? '#6c757d' : (addressConfirmed ? '#28a745' : '#007bff'),
                  color: 'white',
                  border: 'none',
                  padding: '0.75rem 1.5rem',
                  borderRadius: '4px',
                  fontSize: '1rem',
                  cursor: calculatingDistance || !deliveryAddress.trim() ? 'not-allowed' : 'pointer',
                  opacity: calculatingDistance || !deliveryAddress.trim() ? 0.6 : 1,
                  marginBottom: '1rem'
                }}
              >
                {calculatingDistance ? 'Calculating...' : (addressConfirmed ? '✓ Address Confirmed' : 'Confirm Address')}
              </button>
              
              {/* Development Skip Button */}
              {import.meta.env.DEV && (
                <button
                  id="btn-skip-delivery"
                  onClick={() => {
                    if (!deliveryAddress.trim()) {
                      setDeliveryAddress('123 Test Street, Augusta, GA 30901');
                    }
                    if (!cartSettings.location) {
                      cartSettings.setLocation('personal home');
                    }
                    setDeliveryCost(0);
                    setCalculatingDistance(false);
                    setAddressConfirmed(true); // Skip address confirmation in dev mode
                    notifications.show({
                      title: '🚧 Development Mode',
                      message: 'Delivery calculation skipped for testing',
                      color: 'yellow',
                      autoClose: 3000,
                    });
                  }}
                  style={{
                    backgroundColor: '#ffc107',
                    color: '#000',
                    border: 'none',
                    padding: '0.5rem 1rem',
                    borderRadius: '4px',
                    cursor: 'pointer',
                    fontSize: '0.9rem',
                    marginLeft: '1rem'
                  }}
                >
                  🚧 Skip Delivery (Dev Mode)
                </button>
              )}
            </div>
          ) : (
            <div style={{ marginTop: '2rem', marginBottom: '2rem', padding: '1rem', backgroundColor: '#f8f9fa', borderRadius: '4px' }}>
              <p style={{ margin: 0, color: '#666' }}>✓ Gift card orders do not require delivery</p>
            </div>
          );
        })()}

        {/* Event Details - only show when cart has inflateables */}
        {(() => {
          const hasInflateables = cart.some(item => !item.isGiftCard && !item.isMembership);
          return hasInflateables ? (
            <div className="event-details" style={{
              marginTop: '2rem',
              marginBottom: '2rem'
            }}>
              <h3 style={{
                margin: '0 0 1.5rem 0',
                fontSize: '1.5rem',
                fontWeight: '600',
                color: '#212529',
                borderBottom: '2px solid #007bff',
                paddingBottom: '0.5rem'
              }}>Event Settings</h3>
              
              <div className="cart-dropdowns" style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '1.25rem',
                marginBottom: '1.5rem'
              }}>
                {/* Step 1: Event Location Type - Always shown */}
                <label style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.5rem',
                  fontSize: '0.95rem',
                  fontWeight: '500',
                  color: '#495057'
                }}>
                  <span style={{ color: '#212529' }}>Event Location Type:</span>
                  <select 
                    value={cartSettings.location} 
                    onChange={e => cartSettings.setLocation(e.target.value)} 
                    required
                    style={{
                      padding: '0.75rem',
                      border: '1px solid #ced4da',
                      borderRadius: '6px',
                      fontSize: '1rem',
                      backgroundColor: 'white',
                      cursor: 'pointer',
                      transition: 'border-color 0.15s ease-in-out, box-shadow 0.15s ease-in-out'
                    }}
                  >
                    <option value="">Select location type</option>
                    {locationOptions.map(loc => (
                      <option key={loc} value={loc}>{loc}</option>
                    ))}
                  </select>
                </label>

                {/* Step 2: Surface Type - Show only after location is selected */}
                {cartSettings.location && (
                  <label style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.5rem',
                    fontSize: '0.95rem',
                    fontWeight: '500',
                    color: '#495057'
                  }}>
                    <span style={{ color: '#212529' }}>Surface Type:</span>
                    <select 
                      value={cartSettings.surface} 
                      onChange={e => cartSettings.setSurface(e.target.value)} 
                      required
                      style={{
                        padding: '0.75rem',
                        border: '1px solid #ced4da',
                        borderRadius: '6px',
                        fontSize: '1rem',
                        backgroundColor: 'white',
                        cursor: 'pointer',
                        transition: 'border-color 0.15s ease-in-out, box-shadow 0.15s ease-in-out'
                      }}
                    >
                      <option value="">Select surface</option>
                      <option value="grass-stakes">Grass (stakes)</option>
                      <option value="grass-sandbags">Grass (sandbags) (+$50)</option>
                      <option value="concrete">Concrete/Pavement (+$50)</option>
                      <option value="indoor">Indoor (+$50)</option>
                    </select>
                  </label>
                )}

                {/* Step 3: Event Start Time - Show only after surface is selected */}
                {cartSettings.location && cartSettings.surface && (
                  <label style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.5rem',
                    fontSize: '0.95rem',
                    fontWeight: '500',
                    color: '#495057'
                  }}>
                    <span style={{ color: '#212529' }}>Event Start Time:</span>
                    <select 
                      value={cartSettings.deliveryTime} 
                      onChange={e => cartSettings.setDeliveryTime(e.target.value)} 
                      required
                      style={{
                        padding: '0.75rem',
                        border: '1px solid #ced4da',
                        borderRadius: '6px',
                        fontSize: '1rem',
                        backgroundColor: 'white',
                        cursor: 'pointer',
                        transition: 'border-color 0.15s ease-in-out, box-shadow 0.15s ease-in-out'
                      }}
                    >
                      <option value="">Select time</option>
                      {getAvailableDeliveryTimes().map(timeOption => (
                        <option key={timeOption.value} value={timeOption.value}>
                          {timeOption.label}
                        </option>
                      ))}
                      {getAvailableDeliveryTimes().length === 0 && (
                        <option value="" disabled>
                          No times available
                        </option>
                      )}
                    </select>
                    {getAvailableDeliveryTimes().length === 0 && calendarDateRange[0] && (
                      <div style={{ 
                        color: '#dc3545', 
                        fontSize: '0.8rem', 
                        marginTop: '0.25rem',
                        fontStyle: 'italic',
                        lineHeight: '1.4'
                      }}>
                        Same-day bookings require at least 2 hours notice. Please select a different date or call (803) 221-0466 for urgent requests.
                      </div>
                    )}
                  </label>
                )}

                {/* Step 4: Event Duration - Show only after start time is selected */}
                {cartSettings.location && cartSettings.surface && cartSettings.deliveryTime && (
                  <>
                    <label style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '0.5rem',
                      fontSize: '0.95rem',
                      fontWeight: '500',
                      color: '#495057'
                    }}>
                      <span style={{ color: '#212529' }}>Event Duration:</span>
                      <select 
                        value={cartSettings.duration.startsWith('24hours') ? '24hours' : cartSettings.duration} 
                        onChange={e => {
                          const newDuration = e.target.value;
                          cartSettings.setDuration(newDuration);
                          // Reset late pickup if not 24 hours
                          if (newDuration !== '24hours') {
                            setLatePickup('');
                          }
                        }} 
                        required
                        style={{
                          padding: '0.75rem',
                          border: '1px solid #ced4da',
                          borderRadius: '6px',
                          fontSize: '1rem',
                          backgroundColor: 'white',
                          cursor: 'pointer',
                          transition: 'border-color 0.15s ease-in-out, box-shadow 0.15s ease-in-out'
                        }}
                      >
                        <option value="">Select duration</option>
                        {/* Disable 4 hours if start time is 1 PM or later (afternoon/evening) */}
                        {(() => {
                          const timeValue = cartSettings.deliveryTime.toLowerCase();
                          const hour = parseInt(timeValue.replace(/[^\d]/g, '') || '0');
                          const isPM = timeValue.includes('pm');
                          // Disable 4 hours for 1pm and later (but not 12pm/noon)
                          const disable4Hours = isPM && hour >= 1 && hour !== 12;
                          
                          return (
                            <>
                              <option value="4hours" disabled={!availableDurations.has('4hours') || disable4Hours}>
                                4 Hours (-10%){!availableDurations.has('4hours') ? ' - Unavailable' : disable4Hours ? ' - Not available for afternoon/evening events' : ''}
                              </option>
                              <option value="24hours" disabled={!availableDurations.has('24hours')}>
                                24 Hours (Standard){!availableDurations.has('24hours') ? ' - Unavailable' : ''}
                              </option>
                              <option value="48hours" disabled={!availableDurations.has('48hours')}>
                                48 Hours (+50%){!availableDurations.has('48hours') ? ' - Unavailable' : ''}
                              </option>
                            </>
                          );
                        })()}
                      </select>
                      {calendarDateRange[0] && cartSettings.duration && (() => {
                        // Check if the selected duration is available
                        // For 24-hour pickup variants, check against '24hours' availability
                        const durationToCheck = cartSettings.duration.startsWith('24hours') ? '24hours' : cartSettings.duration;
                        return !availableDurations.has(durationToCheck);
                      })() && (
                        <div style={{
                          backgroundColor: '#fff3cd',
                          border: '1px solid #ffc107',
                          borderRadius: '4px',
                          padding: '0.5rem',
                          fontSize: '0.85rem',
                          color: '#856404',
                          marginTop: '0.25rem'
                        }}>
                          ⚠️ Selected duration unavailable - items are booked during this timeframe. Please choose another duration.
                        </div>
                      )}
                    </label>

                    {/* Optional Late Pickup - Only shown when 24 hours is selected */}
                    {(cartSettings.duration === '24hours' || cartSettings.duration.startsWith('24hours-pickup')) && (
                      <label style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '0.5rem',
                        fontSize: '0.95rem',
                        fontWeight: '500',
                        color: '#495057',
                        marginTop: '0.5rem'
                      }}>
                        <span style={{ color: '#212529' }}>
                          <span style={{ fontSize: '0.85rem', color: '#6c757d' }}>Optional: </span>
                          Late Pickup Times
                        </span>
                        <select 
                          value={latePickup}
                          onChange={e => {
                            const newLatePickup = e.target.value;
                            setLatePickup(newLatePickup);
                            // Update cartSettings.duration to include late pickup option
                            if (newLatePickup) {
                              cartSettings.setDuration(`24hours-${newLatePickup}`);
                            } else {
                              cartSettings.setDuration('24hours');
                            }
                          }} 
                          style={{
                            padding: '0.75rem',
                            border: '1px solid #ced4da',
                            borderRadius: '6px',
                            fontSize: '1rem',
                            backgroundColor: 'white',
                            cursor: 'pointer',
                            transition: 'border-color 0.15s ease-in-out, box-shadow 0.15s ease-in-out'
                          }}
                        >
                          <option value="">Standard pickup</option>
                          <option value="pickup6">6pm - $20</option>
                          <option value="pickup7">7pm - $30</option>
                          <option value="pickup8">8pm - $40</option>
                        </select>
                      </label>
                    )}
                  </>
                )}
              </div>

              <div style={{
                backgroundColor: 'white',
                marginTop: '1rem'
              }}>
                <div style={{
                  margin: 0,
                  fontSize: '1rem',
                  color: '#495057',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.5rem'
                }}>
                  {(() => {
                    const startDate = calendarDateRange[0];
                    const endDate = calendarDateRange[1];
                    if (!startDate || !endDate) return <p style={{ margin: 0 }}><strong style={{ color: '#212529' }}>Event Dates:</strong> Not selected</p>;
                    
                    // Calculate event start and end times
                    const eventStart = calculateEventStart(startDate, cartSettings.deliveryTime || '');
                    const eventEnd = calculateEventEnd(eventStart, cartSettings.duration || '24hours');
                    
                    // Format date and time
                    const formatDateTime = (date: Date) => {
                      const dateStr = date.toLocaleDateString();
                      const timeStr = date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
                      return `${dateStr} ${timeStr}`;
                    };
                    
                    return (
                      <>
                        <p style={{ margin: 0 }}>
                          <strong style={{ color: '#212529' }}>Event Start:</strong> {formatDateTime(eventStart)}
                        </p>
                        <p style={{ margin: 0 }}>
                          <strong style={{ color: '#212529' }}>Event End:</strong> {formatDateTime(eventEnd)}
                        </p>
                      </>
                    );
                  })()}
                </div>
              </div>
            </div>
          ) : null;
        })()}

        {/* Promo Code Section - Only show if no regular discounts are active */}
        {!discountCalculation?.hasValidDiscount && cart.some(item => !item.isGiftCard && !item.isMembership) && (
          <div style={{
            backgroundColor: '#f8f9fa',
            border: '2px solid var(--darkBlue)',
            borderRadius: '12px',
            padding: '1.5rem',
            marginTop: '1.5rem',
            marginBottom: '1.5rem'
          }}>
            <h4 style={{
              margin: '0 0 1rem 0',
              color: 'var(--darkBlue)',
              fontSize: '1.1rem',
              fontWeight: '600'
            }}>
              Promo Code
            </h4>
            
            {!appliedPromoCode ? (
              <>
                <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.5rem' }}>
                  <input
                    type="text"
                    value={promoCode}
                    onChange={(e) => {
                      setPromoCode(e.target.value.toUpperCase());
                      setPromoCodeError(null);
                    }}
                    placeholder="Enter promo code"
                    style={{
                      flex: 1,
                      padding: '0.75rem',
                      border: '2px solid #ddd',
                      borderRadius: '6px',
                      fontSize: '1rem',
                      textTransform: 'uppercase'
                    }}
                    disabled={checkingPromoCode}
                  />
                  <button
                    onClick={handleApplyPromoCode}
                    disabled={checkingPromoCode || !promoCode.trim()}
                    style={{
                      backgroundColor: checkingPromoCode || !promoCode.trim() ? '#ccc' : '#007bff',
                      color: 'white',
                      border: 'none',
                      padding: '0.75rem 1.5rem',
                      borderRadius: '6px',
                      cursor: checkingPromoCode || !promoCode.trim() ? 'not-allowed' : 'pointer',
                      fontSize: '1rem',
                      fontWeight: 'bold',
                      whiteSpace: 'nowrap'
                    }}
                  >
                    {checkingPromoCode ? 'Checking...' : 'Apply'}
                  </button>
                </div>
                {promoCodeError && (
                  <div style={{
                    color: '#dc3545',
                    fontSize: '0.9rem',
                    marginTop: '0.5rem'
                  }}>
                    {promoCodeError}
                  </div>
                )}
              </>
            ) : (
              <div style={{ 
                backgroundColor: '#d4edda', 
                border: '2px solid #28a745',
                borderRadius: '8px',
                padding: '1rem'
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <div style={{ fontWeight: 'bold', color: '#155724', marginBottom: '0.25rem' }}>
                      ✓ {appliedPromoCode.code}
                    </div>
                    <div style={{ fontSize: '0.9rem', color: '#155724' }}>
                      {appliedPromoCode.description}
                    </div>
                  </div>
                  <button
                    onClick={handleRemovePromoCode}
                    style={{
                      backgroundColor: '#dc3545',
                      color: 'white',
                      border: 'none',
                      padding: '0.5rem 1rem',
                      borderRadius: '6px',
                      cursor: 'pointer',
                      fontSize: '0.9rem',
                      fontWeight: 'bold'
                    }}
                  >
                    Remove
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Pricing Breakdown */}
        <div className="pricing-breakdown">
          <div className="pricing-row">
            <span>Cart Subtotal:</span>
            <span>${(() => {
              // Calculate base price with wet surcharges and duration multiplier
              const baseCartTotal = cart.reduce((sum, item, index) => {
                if (item.isGiftCard) {
                  return sum + getGiftCardCartValue(item) * item.quantity;
                } else {
                  return sum + getItemDisplayPrice(item, index) * item.quantity;
                }
              }, 0);
              return baseCartTotal.toFixed(2);
            })()}</span>
          </div>
          {(() => {
            // Calculate duration charge separately for display purposes
            const rentalSubtotal = cart.reduce((sum, item) => {
              if (!item.isGiftCard && !item.isMembership) {
                return sum + item.price * item.quantity;
              }
              return sum;
            }, 0);
            const durationCharge = rentalSubtotal * (durationMultiplier - 1);
            
            if (durationCharge !== 0 && rentalSubtotal > 0) {
              return (
                <div className="pricing-row">
                  <span>Event Duration:</span>
                  <span>{durationCharge > 0 ? '+' : ''}${durationCharge.toFixed(2)}</span>
                </div>
              );
            }
            return null;
          })()}
          {surfaceAdj > 0 && (
            <div className="pricing-row">
              <span>Surface Adjustment (per item):</span>
              <span>${surfaceAdj.toFixed(2)}</span>
            </div>
          )}
          {timeAdj > 0 && (
            <div className="pricing-row">
              <span>Early Delivery:</span>
              <span>${timeAdj.toFixed(2)}</span>
            </div>
          )}
          {pickupFee > 0 && (
            <div className="pricing-row">
              <span>Late Pickup Fee:</span>
              <span>${pickupFee.toFixed(2)}</span>
            </div>
          )}
          
          {/* Discount Display */}
          {((discountCalculation?.hasValidDiscount && (discountCalculation?.discountAmount > 0 || isBogoGiftCardActive)) || appliedPromoCode) && (
            <>
              <div className="pricing-row" style={{ 
                color: '#4CAF50', 
                fontWeight: 'bold',
                borderTop: '1px solid #dee2e6',
                paddingTop: '0.5rem',
                marginTop: '0.5rem'
              }}>
                <span>
                  {appliedPromoCode ? (
                    <>Discount (Promo: {appliedPromoCode.code}):</>
                  ) : (
                    <>
                      Discount ({
                        discountCalculation.appliedDiscount === 'sunday10' ? 'Sunday 10% Off' :
                        discountCalculation.appliedDiscount === 'freeGame' ? 'Free Game' :
                        discountCalculation.appliedDiscount === 'bogoGiftCard' ? 'BOGO Gift Card' :
                        'Promo'
                      }):
                      {discountCalculation.freeItemId && (() => {
                        const freeItem = cart.find(item => item.id === discountCalculation.freeItemId);
                        return freeItem ? (
                          <div style={{ fontSize: '0.85rem', fontWeight: 'normal', color: '#666', marginTop: '2px' }}>
                            └ {freeItem.name} (FREE)
                          </div>
                        ) : null;
                      })()}
                      {isBogoGiftCardActive && (
                        <div style={{ fontSize: '0.85rem', fontWeight: 'normal', color: '#666', marginTop: '2px' }}>
                          Free ${bogoFreeGiftCardValue.toFixed(2)} gift card for someone else
                        </div>
                      )}
                    </>
                  )}
                </span>
                <span>
                  {appliedPromoCode ? (
                    <>-${calculatePromoDiscount().toFixed(2)}</>
                  ) : isBogoGiftCardActive ? (
                    <>Free ${bogoFreeGiftCardValue.toFixed(2)}</>
                  ) : (
                    <>
                      <span style={{ textDecoration: 'line-through', color: '#888', marginRight: '8px' }}>
                        ${(subtotal + discountCalculation.discountAmount).toFixed(2)}
                      </span>
                      -${discountCalculation.discountAmount.toFixed(2)}
                    </>
                  )}
                </span>
              </div>
              <div style={{ 
                fontSize: '0.8rem', 
                color: '#856404',
                backgroundColor: '#fff3cd',
                padding: '0.5rem',
                borderRadius: '4px',
                marginTop: '0.5rem',
                marginBottom: '0.5rem'
              }}>
                ⚠️ <strong>One-time use:</strong> This discount can only be used once per account.
              </div>
            </>
          )}
          {!discountCalculation?.userCanUse && discountCalculation?.appliedDiscount && (
            <div style={{ 
              fontSize: '0.85rem', 
              color: '#dc3545',
              backgroundColor: '#f8d7da',
              padding: '0.5rem',
              borderRadius: '4px',
              marginTop: '0.5rem',
              marginBottom: '0.5rem'
            }}>
              ❌ {discountCalculation.usageError || 'Cannot use this discount'}
            </div>
          )}
          
          {/* Display applied pricing rates */}
          {rateBreakdown.length > 0 && (
            <>
              {rateBreakdown.map((rate, index) => (
                <div key={index} className="pricing-row">
                  <span>{rate.name}:</span>
                  <span>${rate.amount.toFixed(2)}</span>
                </div>
              ))}
            </>
          )}
          
          {deliveryCost > 0 && (
            <div className="pricing-row">
              <span>Delivery Cost:</span>
              <span>${deliveryCost.toFixed(2)}</span>
            </div>
          )}
          {salesTax > 0 && (
            <div className="pricing-row">
              <span>Sales Tax (8%):</span>
              <span>${salesTax.toFixed(2)}</span>
            </div>
          )}
          <div className="pricing-total">
            <span>Total:</span>
            <span>${total.toFixed(2)}</span>
          </div>
        </div>
        
        {/* Navigation Buttons */}
        <div className="checkout-navigation-buttons">
          <button
            className="btn-next"
            id="btn-main-flow"
            onClick={() => goToNextStep()}
            disabled={!canShowNextButton()}
          >
            {getNextStepButtonText()} →
          </button>
        </div>
      </div>
      )}

      {/* Party Essentials Step - only for orders with inflateables */}
      {currentStep === 'party-essentials' && (
      <div className="step-container">
       
        
        {/* Party Essentials Carousel */}
        <div className="party-essentials-section" style={{ marginTop: '2rem', marginBottom: '2rem' }}>
         
          <div style={{ position: 'relative' }}>
            {/* Left Arrow */}
            <button
              onClick={() => scrollCarousel('left')}
              disabled={!canScrollLeft()}
              style={{
                position: 'absolute',
                left: '10px',
                top: '50%',
                transform: 'translateY(-50%)',
                zIndex: 10,
                backgroundColor: canScrollLeft() ? 'rgba(0, 123, 255, 0.9)' : 'rgba(128, 128, 128, 0.5)',
                color: 'white',
                border: 'none',
                borderRadius: '50%',
                width: '50px',
                height: '50px',
                fontSize: '24px',
                cursor: canScrollLeft() ? 'pointer' : 'not-allowed',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                boxShadow: '0 2px 8px rgba(0,0,0,0.3)',
                transition: 'all 0.2s ease',
                opacity: canScrollLeft() ? 1 : 0.5
              }}
              onMouseEnter={(e) => {
                if (canScrollLeft()) {
                  e.currentTarget.style.backgroundColor = 'rgba(0, 123, 255, 1)';
                  e.currentTarget.style.transform = 'translateY(-50%) scale(1.1)';
                }
              }}
              onMouseLeave={(e) => {
                if (canScrollLeft()) {
                  e.currentTarget.style.backgroundColor = 'rgba(0, 123, 255, 0.9)';
                  e.currentTarget.style.transform = 'translateY(-50%) scale(1)';
                }
              }}
            >
              ‹
            </button>
            
            {/* Right Arrow */}
            <button
              onClick={() => scrollCarousel('right')}
              disabled={!canScrollRight()}
              style={{
                position: 'absolute',
                right: '10px',
                top: '50%',
                transform: 'translateY(-50%)',
                zIndex: 10,
                backgroundColor: canScrollRight() ? 'rgba(0, 123, 255, 0.9)' : 'rgba(128, 128, 128, 0.5)',
                color: 'white',
                border: 'none',
                borderRadius: '50%',
                width: '50px',
                height: '50px',
                fontSize: '24px',
                cursor: canScrollRight() ? 'pointer' : 'not-allowed',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                boxShadow: '0 2px 8px rgba(0,0,0,0.3)',
                transition: 'all 0.2s ease',
                opacity: canScrollRight() ? 1 : 0.5
              }}
              onMouseEnter={(e) => {
                if (canScrollRight()) {
                  e.currentTarget.style.backgroundColor = 'rgba(0, 123, 255, 1)';
                  e.currentTarget.style.transform = 'translateY(-50%) scale(1.1)';
                }
              }}
              onMouseLeave={(e) => {
                if (canScrollRight()) {
                  e.currentTarget.style.backgroundColor = 'rgba(0, 123, 255, 0.9)';
                  e.currentTarget.style.transform = 'translateY(-50%) scale(1)';
                }
              }}
            >
              ›
            </button>
            
            <div 
              ref={carouselRef}
              className="party-essentials-carousel"
              onScroll={updateCarouselScrollPosition}
            >
            {partyEssentials.map((item) => {
              const isWeekend = calendarDateRange[0] && (calendarDateRange[0].getDay() === 0 || calendarDateRange[0].getDay() === 6);
              const price = isWeekend ? item.weekendPrice : item.weekdayPrice;
              const currentQuantity = lastMinuteAdditions[item.name] || 0;
              const itemSubtotal = currentQuantity * price * durationMultiplier;
              const itemTax = itemSubtotal * 0.08;
              const itemTotal = itemSubtotal + itemTax;
              
              return (
                <div
                  key={item.name}
                  className={`party-essential-item ${currentQuantity > 0 ? 'selected' : ''}`}
                >
                  <img 
                    src={item.img} 
                    alt={item.name}
                    className="party-essential-image"
                  />
                  <h4 className="party-essential-name">{item.name}</h4>
                  <p className="party-essential-price">
                    ${price}/each
                  </p>
                  
                  {currentQuantity > 0 ? (
                    <div className="party-essential-selected">
                      <p className="party-essential-added-info">
                        Added: {currentQuantity} x ${price} = ${itemTotal.toFixed(2)}
                        <br />
                        <small style={{ color: '#666' }}>(includes ${itemTax.toFixed(2)} tax)</small>
                      </p>
                      {getAvailableQuantityForPartyEssentials(item.name) > 1 && (
                        <button
                          id={`btn-change-qty-${item.name.replace(/\s+/g, '-').toLowerCase()}`}
                          className="btn-change-qty"
                          onClick={() => handleAddToOrderClick(item.name)}
                        >
                          Change Qty
                        </button>
                      )}
                      <button
                        id={`btn-remove-last-minute-${item.name.replace(/\s+/g, '-').toLowerCase()}`}
                        className="btn-remove-last-minute"
                        onClick={() => handleAddLastMinuteItem(item.name, 0)}
                      >
                        Remove
                      </button>
                    </div>
                  ) : (
                    <>
                      {loadingAvailability ? (
                        <p className="party-essential-loading">
                          Checking availability...
                        </p>
                      ) : (
                        <>
                          {getAvailableQuantityForItem(item.name) === 0 ? (
                            <>
                              <p className="party-essential-unavailable">
                                Not Available
                              </p>
                              <button
                                className="btn-add-to-order"
                                disabled
                                style={{
                                  opacity: 0.5,
                                  cursor: 'not-allowed'
                                }}
                              >
                                Unavailable
                              </button>
                            </>
                          ) : (
                            <button
                              id={`btn-add-last-minute-${item.name.replace(/\s+/g, '-').toLowerCase()}`}
                              className="btn-add-to-order"
                              onClick={() => handleAddToOrderClick(item.name)}
                            >
                              Add to Order
                            </button>
                          )}
                        </>
                      )}
                    </>
                  )}
                </div>
              );
            })}
          </div>
          </div>
          
          {/* Last-minute additions summary */}
          {Object.values(lastMinuteAdditions).some(qty => qty > 0) && (
            <div style={{
              marginTop: '1rem',
              padding: '1rem',
              backgroundColor: '#f8f9fa',
              borderRadius: '4px',
              border: '1px solid #dee2e6'
            }}>
              <h4 className="essentials-header">Added Essentials:</h4>
              {Object.entries(lastMinuteAdditions)
                .filter(([_, quantity]) => quantity > 0)
                .map(([itemName, quantity]) => {
                  const item = partyEssentials.find(p => p.name === itemName);
                  if (!item) return null;
                  const isWeekend = calendarDateRange[0] && (calendarDateRange[0].getDay() === 0 || calendarDateRange[0].getDay() === 6);
                  const price = isWeekend ? item.weekendPrice : item.weekdayPrice;
                  const itemSubtotal = quantity * price * durationMultiplier;
                  const itemTax = itemSubtotal * 0.08;
                  const itemTotal = itemSubtotal + itemTax;
                  return (
                    <div key={itemName} className="essentials-item-row">
                      <span>{itemName} x{quantity}</span>
                      <span>${itemTotal.toFixed(2)}</span>
                    </div>
                  );
                })
              }
              <div className="essentials-subtotal" style={{ marginTop: '0.5rem', paddingTop: '0.5rem', borderTop: '1px solid #dee2e6' }}>
                <span>Subtotal:</span>
                <span>${lastMinuteTotal.toFixed(2)}</span>
              </div>
              <div className="essentials-tax">
                <span>Sales Tax (8%):</span>
                <span>${(lastMinuteTotal * 0.08).toFixed(2)}</span>
              </div>
              <div className="essentials-total">
                <span>Essentials Total:</span>
                <span>${(lastMinuteTotal + lastMinuteTotal * 0.08).toFixed(2)}</span>
              </div>
            </div>
          )}
        </div>
        
        {/* Navigation Buttons */}
        <div className="checkout-navigation-buttons">
          <button
            className="btn-back"
            id="btn-back-party-essentials"
            onClick={goToPreviousStep}
          >
            ← Back to Cart & Delivery
          </button>
          <button
            className="btn-next"
            id="btn-continue-party-essentials"
            onClick={() => goToNextStep()}
            disabled={!canShowNextButton()}
          >
            {getNextStepButtonText()} →
          </button>
        </div>
      </div>
      )}

      {currentStep === 'contract' && (
        <div className={currentStep === 'contract' ? 'contract-container' : 'step-container'}>
        {/* Contract Section - Only show when currentStep is 'contract' */}
        {currentStep === 'contract' && (
          <ContractSigning
            user={user}
            userProfile={userProfile}
            calendarDateRange={calendarDateRange}
            deliveryAddress={deliveryAddress}
            total={total}
            onContractComplete={handleContractCompletion}
            onValidationChange={handleContractValidationChange}
          />
        )}
        
        {/* Contract Navigation Buttons - Back and complete buttons in same row */}
        {currentStep === 'contract' && (
          <div className="checkout-navigation-buttons">
            <button
              className="btn-back"
              id="btn-back-contract-only"
              onClick={goToPreviousStep}
            >
              ← Back to Order Summary
            </button>
            <button
              className="btn-next"
              id="btn-complete-contract"
              onClick={() => contractValidData && handleContractCompletion(contractValidData)}
              disabled={!isContractValid}
            >
              {isContractValid
                ? 'Complete Contract & Proceed to Payment →'
                : 'Complete All Required Fields Above'}
            </button>
          </div>
        )}
        </div>
      )}

      {currentStep === 'payment' && !paymentCompleted && (
        <div style={{ 
          backgroundColor: 'white', 
          padding: '2rem', 
          borderRadius: '8px', 
          marginBottom: '2rem',
          boxShadow: '0 2px 4px rgba(0,0,0,0.1)'
        }}>
          
          {/* Check if cart has only gift cards/memberships */}
          {(() => {
            const onlyGiftCards = cart.every(item => item.isGiftCard || item.isMembership);
            return onlyGiftCards;
          })() ? (
            // GIFT CARD ONLY CHECKOUT
            <>
              <div style={{ 
                marginBottom: '2rem',
                textAlign: 'center',
                borderBottom: '2px solid #4CAF50',
                paddingBottom: '1rem'
              }}>
                <h2 style={{ margin: '0 0 0.5rem 0', color: '#2e7d32' }}>🎁 Gift Card Purchase</h2>
                <p style={{ margin: 0, color: '#666', fontSize: '0.95rem' }}>
                  Complete your gift card order below
                </p>
              </div>

              {/* Gift Cards in Cart */}
              <div style={{ 
                marginBottom: '2rem',
                padding: '1rem',
                backgroundColor: '#f8f9fa',
                borderRadius: '8px',
                border: '1px solid #dee2e6'
              }}>
                <h3 style={{ margin: '0 0 1rem 0', color: '#333' }}>Your Gift Cards</h3>
                {cart.map((item, index) => item.isGiftCard ? (
                  <div key={index} style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    padding: '0.75rem',
                    backgroundColor: 'white',
                    borderRadius: '4px',
                    marginBottom: '0.5rem',
                    border: '1px solid #dee2e6'
                  }}>
                    <div style={{ flex: 1 }}>
                      <strong>{item.name}</strong>
                      {item.quantity > 1 && <span style={{ color: '#666', marginLeft: '0.5rem' }}>×{item.quantity}</span>}
                      <div style={{ marginTop: '0.75rem' }}>
                        {renderGiftCardValueInput(item, index, 'payment-gift-card-value')}
                      </div>
                    </div>
                    <div style={{ fontWeight: 'bold', color: '#2e7d32' }}>
                      ${(getGiftCardCartValue(item) * item.quantity).toFixed(2)}
                    </div>
                  </div>
                ) : null)}
              </div>

              {/* Pricing Summary */}
              <div style={{ 
                marginBottom: '2rem', 
                padding: '1rem', 
                backgroundColor: '#f8f9fa', 
                borderRadius: '4px' 
              }}>
                <div className="pricing-breakdown">
                  <div className="pricing-row">
                    <span>Subtotal:</span>
                    <span>${cart.reduce((sum, item) => sum + getGiftCardCartValue(item) * item.quantity, 0).toFixed(2)}</span>
                  </div>
                  
                  {/* Discount Display */}
                  {discountCalculation?.hasValidDiscount && (discountCalculation?.discountAmount > 0 || isBogoGiftCardActive) && (
                    <>
                      <div className="pricing-row" style={{ 
                        color: '#4CAF50', 
                        fontWeight: 'bold',
                        borderTop: '1px solid #dee2e6',
                        paddingTop: '0.5rem',
                        marginTop: '0.5rem'
                      }}>
                        <span>
                          Discount ({
                            discountCalculation.appliedDiscount === 'bogoGiftCard' ? 'BOGO Gift Card' : 'Promo'
                          }):
                        </span>
                        <span>
                          {isBogoGiftCardActive
                            ? `Free $${bogoFreeGiftCardValue.toFixed(2)}`
                            : `-$${discountCalculation.discountAmount.toFixed(2)}`}
                        </span>
                      </div>
                      {isBogoGiftCardActive && (
                        <div style={{ fontSize: '0.85rem', color: '#666', marginTop: '0.35rem' }}>
                          Free gifted card will be sent to the recipient email you confirm below.
                        </div>
                      )}
                      <div style={{ 
                        fontSize: '0.8rem', 
                        color: '#856404',
                        backgroundColor: '#fff3cd',
                        padding: '0.5rem',
                        borderRadius: '4px',
                        marginTop: '0.5rem',
                        marginBottom: '0.5rem'
                      }}>
                        ⚠️ <strong>One-time use:</strong> This discount can only be used once per account.
                      </div>
                    </>
                  )}
                  
                  {salesTax > 0 && (
                    <div className="pricing-row">
                      <span>Sales Tax (8%):</span>
                      <span>${salesTax.toFixed(2)}</span>
                    </div>
                  )}
                  <div className="pricing-total">
                    <span>Total:</span>
                    <span>${total.toFixed(2)}</span>
                  </div>
                </div>
              </div>

              {/* BOGO Promotion Message */}
              {isBogoGiftCardActive && cart.some(item => item.isGiftCard) && (
                <div style={{ 
                  marginBottom: '2rem',
                  padding: '1.5rem',
                  backgroundColor: '#fff9c4',
                  border: '2px solid #f9ca24',
                  borderRadius: '8px'
                }}>
                  <h3 style={{ marginTop: 0, marginBottom: '1rem', color: '#f39801' }}>
                    BOGO Special Offer Active!
                  </h3>
                  <p style={{ color: '#8c6d00', marginBottom: '1rem', fontSize: '1rem' }}>
                    <strong>Buy One, Gift One FREE!</strong> You'll receive a free gift card!
                    The promotional card must be sent to someone else.
                  </p>
                  
                  {!promotionalEmailConfirmed ? (
                    <>
                      <div style={{ marginBottom: '0.5rem' }}>
                        <label style={{ 
                          display: 'block', 
                          marginBottom: '0.5rem', 
                          fontWeight: 'bold',
                          color: '#8c6d00'
                        }}>
                          Recipient's Email Address (Required):
                        </label>
                        <input
                          type="email"
                          placeholder="Enter recipient's email (cannot be your email)"
                          value={promotionalGiftCardEmail}
                          onChange={(e) => setPromotionalGiftCardEmail(e.target.value)}
                          required
                          style={{
                            width: '100%',
                            padding: '0.75rem',
                            border: `2px solid ${
                              promotionalGiftCardEmail && !isValidEmail(promotionalGiftCardEmail) ? '#dc3545' :
                              promotionalGiftCardEmail && user?.email && promotionalGiftCardEmail.toLowerCase() === user.email.toLowerCase() ? '#dc3545' : 
                              '#f9ca24'
                            }`,
                            borderRadius: '4px',
                            fontSize: '1rem',
                            backgroundColor: '#fffef5'
                          }}
                        />
                        {promotionalGiftCardEmail && !isValidEmail(promotionalGiftCardEmail) && (
                          <div style={{ 
                            color: '#dc3545', 
                            fontSize: '0.9rem', 
                            marginTop: '0.5rem',
                            padding: '0.5rem',
                            backgroundColor: '#f8d7da',
                            borderRadius: '4px'
                          }}>
                            ⚠️ Please enter a valid email address
                          </div>
                        )}
                        {promotionalGiftCardEmail && isValidEmail(promotionalGiftCardEmail) && user?.email && promotionalGiftCardEmail.toLowerCase() === user.email.toLowerCase() && (
                          <div style={{ 
                            color: '#dc3545', 
                            fontSize: '0.9rem', 
                            marginTop: '0.5rem',
                            padding: '0.5rem',
                            backgroundColor: '#f8d7da',
                            borderRadius: '4px'
                          }}>
                            ⚠️ Promotional gift card must be sent to a different email address
                          </div>
                        )}
                      </div>
                      <div style={{ fontSize: '0.85rem', color: '#8c6d00', fontStyle: 'italic', marginBottom: '1rem' }}>
                        The promotional gift card will be restricted from use on your account to prevent self-redemption.
                      </div>
                      <button
                        onClick={() => {
                          if (!promotionalGiftCardEmail || promotionalGiftCardEmail.trim() === '') {
                            notifications.show({
                              title: 'Email Required',
                              message: 'Please enter a recipient email address for the promotional gift card.',
                              color: 'red',
                            });
                            return;
                          }
                          if (!isValidEmail(promotionalGiftCardEmail)) {
                            notifications.show({
                              title: 'Invalid Email Format',
                              message: 'Please enter a valid email address (e.g., example@email.com).',
                              color: 'red',
                            });
                            return;
                          }
                          if (promotionalGiftCardEmail.toLowerCase() === user?.email?.toLowerCase()) {
                            notifications.show({
                              title: 'Invalid Email',
                              message: 'Promotional gift card must be sent to a different email address.',
                              color: 'red',
                            });
                            return;
                          }
                          setPromotionalEmailConfirmed(true);
                          notifications.show({
                            title: 'Email Confirmed',
                            message: `Promotional gift card will be sent to ${promotionalGiftCardEmail}`,
                            color: 'green',
                          });
                        }}
                        disabled={!promotionalGiftCardEmail || !isValidEmail(promotionalGiftCardEmail) || promotionalGiftCardEmail.toLowerCase() === user?.email?.toLowerCase()}
                        style={{
                          width: '100%',
                          padding: '0.75rem',
                          backgroundColor: promotionalGiftCardEmail && isValidEmail(promotionalGiftCardEmail) && promotionalGiftCardEmail.toLowerCase() !== user?.email?.toLowerCase() ? '#f9ca24' : '#ccc',
                          color: '#333',
                          border: 'none',
                          borderRadius: '4px',
                          fontSize: '1rem',
                          fontWeight: 'bold',
                          cursor: promotionalGiftCardEmail && isValidEmail(promotionalGiftCardEmail) && promotionalGiftCardEmail.toLowerCase() !== user?.email?.toLowerCase() ? 'pointer' : 'not-allowed',
                          transition: 'all 0.2s'
                        }}
                      >
                        ✓ Confirm Recipient Email
                      </button>
                    </>
                  ) : (
                    <div>
                      <div style={{ 
                        padding: '1rem',
                        backgroundColor: '#c8e6c9',
                        borderRadius: '4px',
                        marginBottom: '1rem'
                      }}>
                        <div style={{ fontWeight: 'bold', color: '#1b5e20', marginBottom: '0.5rem' }}>
                          ✓ Recipient Email Confirmed
                        </div>
                        <div style={{ color: '#2e7d32', fontSize: '0.95rem' }}>
                          Promotional gift card will be sent to: <strong>{promotionalGiftCardEmail}</strong>
                        </div>
                      </div>
                      <button
                        onClick={() => {
                          setPromotionalEmailConfirmed(false);
                        }}
                        style={{
                          width: '100%',
                          padding: '0.75rem',
                          backgroundColor: '#fff',
                          color: '#f39801',
                          border: '2px solid #f9ca24',
                          borderRadius: '4px',
                          fontSize: '1rem',
                          fontWeight: 'bold',
                          cursor: 'pointer',
                          transition: 'all 0.2s'
                        }}
                      >
                        ✏️ Change Recipient Email
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Wallet Section for Gift Cards */}
              {userWallet && userWallet.balance > 0 && (
                <div style={{ 
                  marginBottom: '2rem',
                  padding: '1rem',
                  backgroundColor: '#e8f5e8',
                  border: '2px solid #4CAF50',
                  borderRadius: '8px'
                }}>
                  <h3 style={{ marginBottom: '1rem', color: '#2e7d32' }}>💰 Wallet Balance</h3>
                  <div style={{ 
                    display: 'flex', 
                    alignItems: 'center', 
                    justifyContent: 'space-between',
                    marginBottom: '1rem'
                  }}>
                    <div>
                      <div style={{ fontSize: '1.2rem', fontWeight: 'bold', color: '#2e7d32' }}>
                        Available: ${userWallet.balance.toFixed(2)}
                      </div>
                      {useWalletFirst && (
                        <div style={{ fontSize: '0.9rem', color: '#666', marginTop: '0.5rem' }}>
                          Applied: ${walletAppliedAmount.toFixed(2)} | 
                          PayPal: ${calculatePayPalAmount().toFixed(2)}
                        </div>
                      )}
                    </div>
                    <label style={{ 
                      display: 'flex', 
                      alignItems: 'center', 
                      cursor: 'pointer',
                      fontSize: '1rem',
                      color: '#2e7d32',
                      fontWeight: '600'
                    }}>
                      <input
                        type="checkbox"
                        checked={useWalletFirst}
                        onChange={(e) => setUseWalletFirst(e.target.checked)}
                        style={{ 
                          marginRight: '0.5rem',
                          transform: 'scale(1.2)'
                        }}
                      />
                      Use Wallet First
                    </label>
                  </div>
                  {useWalletFirst && walletAppliedAmount >= parseFloat(calculateTotalAmount()) && (
                    <div style={{ 
                      padding: '1rem',
                      backgroundColor: '#c8e6c9',
                      borderRadius: '4px',
                      textAlign: 'center',
                      fontWeight: 'bold',
                      color: '#1b5e20'
                    }}>
                      🎉 Order fully covered by wallet! No additional payment needed.
                    </div>
                  )}
                </div>
              )}

              {shouldRequirePrePaymentAuthorizationHold() && !authorizationHoldCompleted && renderPrePaymentAuthorizationHold()}

              {/* Payment Buttons */}
              <div style={{ marginBottom: '2rem' }}>
                <h3 style={{ marginBottom: '1rem', color: '#333', textAlign: 'center' }}>
                  {useWalletFirst && calculatePayPalAmount() > 0 
                    ? `Complete Payment ($${calculatePayPalAmount().toFixed(2)})`
                    : useWalletFirst && calculatePayPalAmount() <= 0
                    ? 'Complete Order'
                    : 'Complete Payment'}
                </h3>
                
                {/* Wallet-only completion button */}
                {useWalletFirst && calculatePayPalAmount() <= 0 && (!shouldRequirePrePaymentAuthorizationHold() || authorizationHoldCompleted) && (
                  <>
                    {/* Show warning message if BOGO is active but email not confirmed */}
                    {isBogoGiftCardActive && !promotionalEmailConfirmed ? (
                      <div style={{ 
                        padding: '2rem', 
                        backgroundColor: '#fff9c4', 
                        borderRadius: '8px',
                        border: '2px solid #f9ca24',
                        textAlign: 'center'
                      }}>
                        <div style={{ fontSize: '1.2rem', marginBottom: '1rem', color: '#f39801', fontWeight: 'bold' }}>
                          ⚠️ Confirmation Required
                        </div>
                        <p style={{ margin: 0, color: '#8c6d00', fontSize: '1rem' }}>
                          Please confirm the recipient email address for the promotional gift card above before proceeding to payment.
                        </p>
                      </div>
                    ) : (
                      <div style={{ 
                        textAlign: 'center',
                        padding: '2rem',
                        backgroundColor: '#e8f5e8',
                        borderRadius: '8px',
                        border: '2px solid #4CAF50'
                      }}>
                        <div style={{ 
                          fontSize: '1.3rem', 
                          color: '#2e7d32',
                          marginBottom: '1rem',
                          fontWeight: 'bold'
                        }}>
                          🎉 Order fully covered by wallet balance!
                        </div>
                        <button
                          onClick={async () => await onWalletOnlyPayment()}
                          disabled={processingPayment || (shouldRequirePrePaymentAuthorizationHold() && !authorizationHoldCompleted)}
                          style={{
                            backgroundColor: '#4CAF50',
                            color: 'white',
                            border: 'none',
                            padding: '1rem 2rem',
                            borderRadius: '8px',
                            fontSize: '1.1rem',
                            fontWeight: 'bold',
                            cursor: (processingPayment || (shouldRequirePrePaymentAuthorizationHold() && !authorizationHoldCompleted)) ? 'not-allowed' : 'pointer',
                            opacity: (processingPayment || (shouldRequirePrePaymentAuthorizationHold() && !authorizationHoldCompleted)) ? 0.6 : 1,
                            boxShadow: '0 4px 8px rgba(76, 175, 80, 0.3)'
                          }}
                        >
                          {processingPayment ? 'Processing...' : (shouldRequirePrePaymentAuthorizationHold() && !authorizationHoldCompleted) ? 'Authorize Hold First' : 'Complete Order with Wallet'}
                        </button>
                      </div>
                    )}
                  </>
                )}
                
                {/* PayPal buttons */}
                {(!useWalletFirst || calculatePayPalAmount() > 0) && (!shouldRequirePrePaymentAuthorizationHold() || authorizationHoldCompleted) && (
                  <>
                    {/* Show warning message if BOGO is active but email not confirmed */}
                    {isBogoGiftCardActive && !promotionalEmailConfirmed ? (
                      <div style={{ 
                        padding: '2rem', 
                        backgroundColor: '#fff9c4', 
                        borderRadius: '8px',
                        border: '2px solid #f9ca24',
                        textAlign: 'center'
                      }}>
                        <div style={{ fontSize: '1.2rem', marginBottom: '1rem', color: '#f39801', fontWeight: 'bold' }}>
                          ⚠️ Confirmation Required
                        </div>
                        <p style={{ margin: 0, color: '#8c6d00', fontSize: '1rem' }}>
                          Please confirm the recipient email address for the promotional gift card above before proceeding to payment.
                        </p>
                      </div>
                    ) : (
                      <>
                        {processingPayment && (
                          <div style={{ 
                            padding: '1rem', 
                            backgroundColor: '#e3f2fd', 
                            borderRadius: '4px', 
                            marginBottom: '1rem',
                            textAlign: 'center'
                          }}>
                            <p style={{ margin: 0, color: '#1976d2' }}>Processing payment...</p>
                          </div>
                        )}
                        
                        <div style={{ 
                          display: 'flex', 
                          flexDirection: 'column',
                          gap: '1rem',
                          width: '100%',
                          maxWidth: '500px',
                          margin: '0 auto'
                        }}>
                          <PayPalScriptProvider
                            key={`paypal-checkout-capture-${pendingBookingId || 'new'}-${calculatePayPalAmount()}`}
                            options={{
                            clientId: "AWT5np0jyr8BIdzyJvoWm0X9158l2F0l0rPjE6q925D5VnZVix4uwDRSivBe8Vs4sjCO8Hu-io5mSxM0",
                            currency: "USD",
                            intent: "capture",
                            dataNamespace: "paypalCheckoutCapture",
                            components: "buttons,funding-eligibility",
                            "enable-funding": "card,paylater,venmo",
                            "disable-funding": ""
                          }}>
                            {/* Credit/Debit Card Button */}
                            <div style={{ width: '100%' }}>
                              <PayPalButtons
                                style={{ 
                                  layout: "vertical",
                                  color: "black",
                                  shape: "rect",
                                  label: "pay",
                                  height: 45,
                                  tagline: false
                                }}
                                fundingSource="card"
                                createOrder={createPayPalOrder}
                                onApprove={onPayPalApprove}
                                onError={onPayPalError}
                                disabled={processingPayment}
                                forceReRender={[calculatePayPalAmount()]}
                              />
                            </div>
                            
                            {/* PayPal Button */}
                            <div style={{ width: '100%' }}>
                              <PayPalButtons
                                style={{ 
                                  layout: "vertical",
                                  color: "gold",
                                  shape: "rect",
                                  label: "paypal",
                                  height: 45,
                                  tagline: false
                                }}
                                fundingSource="paypal"
                                createOrder={createPayPalOrder}
                                onApprove={onPayPalApprove}
                            onError={onPayPalError}
                            disabled={processingPayment}
                            forceReRender={[calculatePayPalAmount()]}
                          />
                        </div>
                        
                        {/* Venmo Button */}
                        <div style={{ width: '100%' }}>
                          <PayPalButtons
                            style={{ 
                              layout: "vertical",
                              color: "blue",
                              shape: "rect",
                              label: "pay",
                              height: 45,
                              tagline: false
                            }}
                            fundingSource="venmo"
                            createOrder={createPayPalOrder}
                            onApprove={onPayPalApprove}
                            onError={onPayPalError}
                            disabled={processingPayment}
                            forceReRender={[calculatePayPalAmount()]}
                          />
                        </div>
                      </PayPalScriptProvider>
                    </div>
                      </>
                    )}
                  </>
                )}
              </div>
            </>
          ) : (
            // RENTAL ORDER CHECKOUT (EXISTING CODE)
            <>
          {/* Empty Cart Check for Resumed Bookings */}
          {cart.length === 0 && pendingBookingId && (
            <div style={{
              backgroundColor: '#fff3cd',
              border: '1px solid #ffeaa7',
              borderRadius: '8px',
              padding: '1rem',
              marginBottom: '1rem',
              textAlign: 'center'
            }}>
              <h3 style={{ color: '#856404', marginBottom: '0.5rem' }}>⚠️ Cart is Empty</h3>
              <p style={{ color: '#856404', marginBottom: '1rem' }}>
                Your cart is empty, but you have a booking in progress. This might happen if your session expired or the booking data couldn't be restored.
              </p>
              <div style={{ display: 'flex', gap: '1rem', justifyContent: 'center', flexWrap: 'wrap' }}>
                <button
                  onClick={() => {
                    // Clear the booking and redirect to home
                    setPendingBookingId('');
                    setCurrentStep('cart-delivery');
                    localStorage.removeItem('resumeBookingId');
                    navigate('/');
                  }}
                  style={{
                    backgroundColor: '#6c757d',
                    color: 'white',
                    border: 'none',
                    padding: '0.75rem 1.5rem',
                    borderRadius: '4px',
                    cursor: 'pointer'
                  }}
                >
                  Start New Booking
                </button>
                <button
                  onClick={async () => {
                    // Try to reload booking data
                    if (pendingBookingId) {
                      try {
                        // Debug log removed
                        const booking = await loadBookingData(pendingBookingId);
                        // Debug log removed
                        
                        if (booking?.orderDetails?.items) {
                          // Debug log removed
                          const restoredCart = booking.orderDetails.items.map((item, index) => ({
                            id: `${item.name.toLowerCase().replace(/[^a-z0-9]/g, '-')}-${index}`,
                            name: item.name,
                            price: item.price,
                            quantity: item.quantity,
                            category: 'inflateable',
                            wetDry: (item as any).wetDry || 'Wet/Dry',
                            wet: true,
                            dry: true
                          }));
                          
                          // Debug log removed
                          setCart(restoredCart);
                          
                          notifications.show({
                            title: '✅ Cart Restored',
                            message: 'Successfully restored your cart items.',
                            color: 'green',
                            autoClose: 3000,
                          });
                        } else {
                          console.warn('❌ [RESTORE] No items found in booking orderDetails');
                          notifications.show({
                            title: '⚠️ No Items Found',
                            message: 'No items found in the booking to restore.',
                            color: 'orange',
                            autoClose: 5000,
                          });
                        }
                      } catch (error) {
                        console.error('❌ [RESTORE] Error reloading booking:', error);
                        notifications.show({
                          title: '❌ Restore Failed',
                          message: 'Could not restore cart items from booking.',
                          color: 'red',
                          autoClose: 5000,
                        });
                      }
                    } else {
                      console.warn('❌ [RESTORE] No pendingBookingId available');
                      notifications.show({
                        title: '❌ No Booking ID',
                        message: 'No booking ID found to restore from.',
                        color: 'red',
                        autoClose: 5000,
                      });
                    }
                  }}
                  style={{
                    backgroundColor: '#007bff',
                    color: 'white',
                    border: 'none',
                    padding: '0.75rem 1.5rem',
                    borderRadius: '4px',
                    cursor: 'pointer'
                  }}
                >
                  Try to Restore Cart
                </button>
              </div>
            </div>
          )}
          
          {/* Call Requirement Notice */}
          {requiresPhoneCall && (
            <div style={{ 
              backgroundColor: '#fff3cd', 
              border: '1px solid #ffeaa7',
              borderRadius: '8px',
              padding: '1.5rem',
              marginBottom: '2rem',
              textAlign: 'center'
            }}>
              <h3 style={{ 
                color: '#856404', 
                marginBottom: '1rem',
                fontSize: '1.2rem',
                fontWeight: 'bold'
              }}>
                📞 Phone Verification Required
              </h3>
              <p style={{ 
                color: '#856404', 
                marginBottom: '1rem',
                fontSize: '1rem',
                lineHeight: '1.5'
              }}>
                Your booking is scheduled within the next 2 days. To ensure availability and proper setup, 
                please call us to verify your order before completing payment.
              </p>
              <div style={{ 
                fontSize: '1.3rem', 
                fontWeight: 'bold',
                color: '#dc3545',
                marginBottom: '1rem'
              }}>
                📞 (803) 221-0466
              </div>
              <p style={{ 
                color: '#856404', 
                fontSize: '0.9rem',
                fontStyle: 'italic',
                marginBottom: '1.5rem'
              }}>
                Your booking is scheduled within the next 2 days and requires manual verification. 
                Your booking has been saved as deferred. Please call us to confirm availability.
                After confirmation, we will send you a payment link via email.
              </p>
              
              <button
                onClick={handleCancelBooking}
                style={{
                  backgroundColor: '#dc3545',
                  color: 'white',
                  border: 'none',
                  padding: '0.75rem 1.5rem',
                  borderRadius: '4px',
                  fontSize: '1rem',
                  fontWeight: 'bold',
                  cursor: 'pointer'
                }}
              >
                Cancel Booking
              </button>
            </div>
          )}
          
          {/* Event Dates Display */}
          <div style={{
            backgroundColor: 'white',
            marginBottom: '1rem',
            padding: '1rem',
            borderRadius: '4px',
            border: '1px solid #dee2e6'
          }}>
            <p style={{
              margin: 0,
              fontSize: '1rem',
              color: '#495057'
            }}>
              <strong style={{ color: '#212529' }}>Event Dates:</strong>{' '}
              {(() => {
                const startDate = calendarDateRange[0];
                const endDate = calendarDateRange[1];
                if (!startDate || !endDate) return 'Not selected';
                
                const timeDisplay = cartSettings.deliveryTime ? ` at ${cartSettings.deliveryTime}` : '';
                
                if (cartSettings.duration === '4hours') {
                  return `${startDate.toLocaleDateString()}${timeDisplay}`;
                } else if (cartSettings.duration === '24hours' || cartSettings.duration.startsWith('24hours-pickup')) {
                  const nextDay = new Date(startDate);
                  nextDay.setDate(nextDay.getDate() + 1);
                  return `${startDate.toLocaleDateString()} - ${nextDay.toLocaleDateString()}${timeDisplay}`;
                } else if (cartSettings.duration === '48hours') {
                  const twoDaysLater = new Date(startDate);
                  twoDaysLater.setDate(twoDaysLater.getDate() + 2);
                  return `${startDate.toLocaleDateString()} - ${twoDaysLater.toLocaleDateString()}${timeDisplay}`;
                } else {
                  return `${startDate.toLocaleDateString()} - ${endDate.toLocaleDateString()}${timeDisplay}`;
                }
              })()}
            </p>
          </div>
          
          {/* Promo Code Section - Only show if no regular discount is active */}
          {!discountCalculation?.hasValidDiscount && (
            <div style={{
              backgroundColor: 'white',
              marginBottom: '1rem',
              padding: '1rem',
              borderRadius: '4px',
              border: '1px solid #dee2e6'
            }}>
              <h3 style={{ margin: '0 0 0.75rem 0', fontSize: '1rem', color: '#333' }}>Promo Code</h3>
              {!appliedPromoCode ? (
                <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'flex-start' }}>
                  <div style={{ flex: 1 }}>
                    <input
                      type="text"
                      value={promoCode}
                      onChange={(e) => {
                        setPromoCode(e.target.value.toUpperCase());
                        setPromoCodeError('');
                      }}
                      placeholder="Enter promo code"
                      style={{
                        width: '100%',
                        padding: '0.5rem',
                        border: `1px solid ${promoCodeError ? '#dc3545' : '#ced4da'}`,
                        borderRadius: '4px',
                        fontSize: '0.95rem',
                        textTransform: 'uppercase',
                        color: '#495057'
                      }}
                      disabled={checkingPromoCode}
                    />
                    {promoCodeError && (
                      <div style={{ color: '#dc3545', fontSize: '0.85rem', marginTop: '0.25rem' }}>
                        {promoCodeError}
                      </div>
                    )}
                  </div>
                  <button
                    onClick={handleApplyPromoCode}
                    disabled={!promoCode.trim() || checkingPromoCode}
                    style={{
                      padding: '0.5rem 1rem',
                      backgroundColor: !promoCode.trim() || checkingPromoCode ? '#6c757d' : '#28a745',
                      color: 'white',
                      border: 'none',
                      borderRadius: '4px',
                      fontSize: '0.95rem',
                      cursor: !promoCode.trim() || checkingPromoCode ? 'not-allowed' : 'pointer',
                      whiteSpace: 'nowrap'
                    }}
                  >
                    {checkingPromoCode ? 'Checking...' : 'Apply'}
                  </button>
                </div>
              ) : (
                <div style={{
                  backgroundColor: '#d4edda',
                  border: '1px solid #c3e6cb',
                  borderRadius: '4px',
                  padding: '0.75rem',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center'
                }}>
                  <div>
                    <div style={{ color: '#155724', fontWeight: 'bold', marginBottom: '0.25rem' }}>
                      ✓ Promo code applied: {appliedPromoCode.code}
                    </div>
                    {appliedPromoCode.description && (
                      <div style={{ color: '#155724', fontSize: '0.85rem' }}>
                        {appliedPromoCode.description}
                      </div>
                    )}
                  </div>
                  <button
                    onClick={handleRemovePromoCode}
                    style={{
                      padding: '0.5rem 1rem',
                      backgroundColor: '#dc3545',
                      color: 'white',
                      border: 'none',
                      borderRadius: '4px',
                      fontSize: '0.9rem',
                      cursor: 'pointer'
                    }}
                  >
                    Remove
                  </button>
                </div>
              )}
            </div>
          )}
          
          {/* Detailed Pricing Breakdown */}
          <div style={{ 
            marginBottom: '2rem', 
            padding: '1rem', 
            backgroundColor: '#f8f9fa', 
            borderRadius: '4px' 
          }}>
            <div className="pricing-breakdown">
              <div className="pricing-row">
                <span>Cart Subtotal:</span>
                <span>${(() => {
                  const baseCartTotal = cart.reduce((sum, item, index) => {
                    if (item.isGiftCard) {
                      return sum + getGiftCardCartValue(item) * item.quantity;
                    } else {
                      return sum + getItemDisplayPrice(item, index) * item.quantity;
                    }
                  }, 0);
                  return baseCartTotal.toFixed(2);
                })()}</span>
              </div>
              {(() => {
                const rentalSubtotal = cart.reduce((sum, item) => {
                  if (!item.isGiftCard && !item.isMembership) {
                    return sum + item.price * item.quantity;
                  }
                  return sum;
                }, 0);
                const durationCharge = rentalSubtotal * (durationMultiplier - 1);
                
                if (durationCharge !== 0 && rentalSubtotal > 0) {
                  return (
                    <div className="pricing-row">
                      <span>Event Duration:</span>
                      <span>{durationCharge > 0 ? '+' : ''}${durationCharge.toFixed(2)}</span>
                    </div>
                  );
                }
                return null;
              })()}
              {surfaceAdj > 0 && (
                <div className="pricing-row">
                  <span>Surface Adjustment (per item):</span>
                  <span>${surfaceAdj.toFixed(2)}</span>
                </div>
              )}
              {timeAdj > 0 && (
                <div className="pricing-row">
                  <span>Early Delivery:</span>
                  <span>${timeAdj.toFixed(2)}</span>
                </div>
              )}
              {pickupFee > 0 && (
                <div className="pricing-row">
                  <span>Late Pickup Fee:</span>
                  <span>${pickupFee.toFixed(2)}</span>
                </div>
              )}
              {lastMinuteTotal > 0 && (
                <div className="pricing-row">
                  <span>Party Essentials:</span>
                  <span>${lastMinuteTotal.toFixed(2)}</span>
                </div>
              )}
              
              {/* Discount Display */}
              {((discountCalculation?.hasValidDiscount && (discountCalculation?.discountAmount > 0 || isBogoGiftCardActive)) || appliedPromoCode) && (
                <>
                  <div className="pricing-row" style={{ 
                    color: '#4CAF50', 
                    fontWeight: 'bold',
                    borderTop: '1px solid #dee2e6',
                    paddingTop: '0.5rem',
                    marginTop: '0.5rem'
                  }}>
                    <span>
                      {appliedPromoCode ? (
                        <>Discount (Promo: {appliedPromoCode.code}):</>
                      ) : (
                        <>
                          Discount ({
                            discountCalculation.appliedDiscount === 'sunday10' ? 'Sunday 10% Off' :
                            discountCalculation.appliedDiscount === 'freeGame' ? 'Free Game' :
                            discountCalculation.appliedDiscount === 'bogoGiftCard' ? 'BOGO Gift Card' :
                            'Promo'
                          }):
                          {discountCalculation.freeItemId && (() => {
                            const freeItem = cart.find(item => item.id === discountCalculation.freeItemId);
                            return freeItem ? (
                              <div style={{ fontSize: '0.85rem', fontWeight: 'normal', color: '#666', marginTop: '2px' }}>
                                └ {freeItem.name} (FREE)
                              </div>
                        ) : null;
                      })()}
                          {isBogoGiftCardActive && (
                            <div style={{ fontSize: '0.85rem', fontWeight: 'normal', color: '#666', marginTop: '2px' }}>
                              Free ${bogoFreeGiftCardValue.toFixed(2)} gift card for someone else
                            </div>
                          )}
                        </>
                      )}
                    </span>
                    <span>
                      {appliedPromoCode ? (
                        <>-${calculatePromoDiscount().toFixed(2)}</>
                      ) : isBogoGiftCardActive ? (
                        <>Free ${bogoFreeGiftCardValue.toFixed(2)}</>
                      ) : (
                        <>
                          <span style={{ textDecoration: 'line-through', color: '#888', marginRight: '8px' }}>
                            ${(subtotal + discountCalculation.discountAmount).toFixed(2)}
                          </span>
                          -${discountCalculation.discountAmount.toFixed(2)}
                        </>
                      )}
                    </span>
                  </div>
                  <div style={{ 
                    fontSize: '0.8rem', 
                    color: '#856404',
                    backgroundColor: '#fff3cd',
                    padding: '0.5rem',
                    borderRadius: '4px',
                    marginTop: '0.5rem',
                    marginBottom: '0.5rem'
                  }}>
                    ⚠️ <strong>One-time use:</strong> This discount can only be used once per account.
                  </div>
                </>
              )}
              {!discountCalculation?.userCanUse && discountCalculation?.appliedDiscount && (
                <div style={{ 
                  fontSize: '0.85rem', 
                  color: '#dc3545',
                  backgroundColor: '#f8d7da',
                  padding: '0.5rem',
                  borderRadius: '4px',
                  marginTop: '0.5rem',
                  marginBottom: '0.5rem'
                }}>
                  ❌ {discountCalculation.usageError || 'Cannot use this discount'}
                </div>
              )}
              
              {/* Display applied pricing rates */}
              {rateBreakdown.length > 0 && (
                <>
                  {rateBreakdown.map((rate, index) => (
                    <div key={index} className="pricing-row">
                      <span>{rate.name}:</span>
                      <span>${rate.amount.toFixed(2)}</span>
                    </div>
                  ))}
                </>
              )}
              
              {deliveryCost > 0 && (
                <div className="pricing-row">
                  <span>Delivery Cost:</span>
                  <span>${deliveryCost.toFixed(2)}</span>
                </div>
              )}
              {salesTax > 0 && (
                <div className="pricing-row">
                  <span>Sales Tax (8%):</span>
                  <span>${salesTax.toFixed(2)}</span>
                </div>
              )}
              {actualAmountPaid && actualAmountPaid > 0 && (
                <div className="pricing-row" style={{ color: '#28a745', fontWeight: 'bold' }}>
                  <span>Deposit Already Paid:</span>
                  <span>-${actualAmountPaid.toFixed(2)}</span>
                </div>
              )}
              <div className="pricing-total">
                <span>Total:</span>
                <span>${total.toFixed(2)}</span>
              </div>
            </div>
          </div>

          {/* Promotional Gift Card Section - Show when BOGO discount is active AND has gift cards */}
          {isBogoGiftCardActive && cart.some(item => item.isGiftCard) && (
            <div style={{ 
              marginBottom: '2rem',
              padding: '1rem',
              backgroundColor: '#fff9c4',
              border: '2px solid #f9ca24',
              borderRadius: '8px'
            }}>
              <h3 style={{ marginBottom: '1rem', color: '#f39801' }}>🎁 BOGO Special Offer!</h3>
              <p style={{ color: '#8c6d00', marginBottom: '1rem' }}>
                You qualify for a FREE gift card with your purchase! 
                The promotional gift card will be sent separately and must be used by someone else.
              </p>
              
              {!promotionalEmailConfirmed ? (
                <>
                  <div style={{ marginBottom: '0.5rem' }}>
                    <label style={{ 
                      display: 'block', 
                      marginBottom: '0.5rem', 
                      fontWeight: 'bold',
                      color: '#8c6d00'
                    }}>
                      Recipient's Email Address (Required):
                    </label>
                    <input
                      type="email"
                      placeholder="Enter recipient's email (cannot be your email)"
                      value={promotionalGiftCardEmail}
                      onChange={(e) => setPromotionalGiftCardEmail(e.target.value)}
                      required
                      style={{
                        width: '100%',
                        padding: '0.75rem',
                        border: `2px solid ${
                          promotionalGiftCardEmail && !isValidEmail(promotionalGiftCardEmail) ? '#dc3545' :
                          promotionalGiftCardEmail && user?.email && promotionalGiftCardEmail.toLowerCase() === user.email.toLowerCase() ? '#dc3545' : 
                          '#f9ca24'
                        }`,
                        borderRadius: '4px',
                        fontSize: '1rem',
                        backgroundColor: '#fffef5'
                      }}
                    />
                    {promotionalGiftCardEmail && !isValidEmail(promotionalGiftCardEmail) && (
                      <div style={{ 
                        color: '#dc3545', 
                        fontSize: '0.9rem', 
                        marginTop: '0.5rem',
                        padding: '0.5rem',
                        backgroundColor: '#f8d7da',
                        borderRadius: '4px'
                      }}>
                        ⚠️ Please enter a valid email address
                      </div>
                    )}
                    {promotionalGiftCardEmail && isValidEmail(promotionalGiftCardEmail) && user?.email && promotionalGiftCardEmail.toLowerCase() === user.email.toLowerCase() && (
                      <div style={{ 
                        color: '#dc3545', 
                        fontSize: '0.9rem', 
                        marginTop: '0.5rem',
                        padding: '0.5rem',
                        backgroundColor: '#f8d7da',
                        borderRadius: '4px'
                      }}>
                        ⚠️ Promotional gift card must be sent to a different email address
                      </div>
                    )}
                  </div>
                  <div style={{ fontSize: '0.85rem', color: '#8c6d00', fontStyle: 'italic', marginBottom: '1rem' }}>
                    The promotional gift card will be restricted from use on your account to prevent self-redemption.
                  </div>
                  <button
                    onClick={() => {
                      if (!promotionalGiftCardEmail || promotionalGiftCardEmail.trim() === '') {
                        notifications.show({
                          title: 'Email Required',
                          message: 'Please enter a recipient email address for the promotional gift card.',
                          color: 'red',
                        });
                        return;
                      }
                      if (!isValidEmail(promotionalGiftCardEmail)) {
                        notifications.show({
                          title: 'Invalid Email Format',
                          message: 'Please enter a valid email address (e.g., example@email.com).',
                          color: 'red',
                        });
                        return;
                      }
                      if (promotionalGiftCardEmail.toLowerCase() === user?.email?.toLowerCase()) {
                        notifications.show({
                          title: 'Invalid Email',
                          message: 'Promotional gift card must be sent to a different email address.',
                          color: 'red',
                        });
                        return;
                      }
                      setPromotionalEmailConfirmed(true);
                      notifications.show({
                        title: 'Email Confirmed',
                        message: `Promotional gift card will be sent to ${promotionalGiftCardEmail}`,
                        color: 'green',
                      });
                    }}
                    disabled={!promotionalGiftCardEmail || !isValidEmail(promotionalGiftCardEmail) || promotionalGiftCardEmail.toLowerCase() === user?.email?.toLowerCase()}
                    style={{
                      width: '100%',
                      padding: '0.75rem',
                      backgroundColor: promotionalGiftCardEmail && isValidEmail(promotionalGiftCardEmail) && promotionalGiftCardEmail.toLowerCase() !== user?.email?.toLowerCase() ? '#f9ca24' : '#ccc',
                      color: '#333',
                      border: 'none',
                      borderRadius: '4px',
                      fontSize: '1rem',
                      fontWeight: 'bold',
                      cursor: promotionalGiftCardEmail && isValidEmail(promotionalGiftCardEmail) && promotionalGiftCardEmail.toLowerCase() !== user?.email?.toLowerCase() ? 'pointer' : 'not-allowed',
                      transition: 'all 0.2s'
                    }}
                  >
                    ✓ Confirm Recipient Email
                  </button>
                </>
              ) : (
                <div>
                  <div style={{ 
                    padding: '1rem',
                    backgroundColor: '#c8e6c9',
                    borderRadius: '4px',
                    marginBottom: '1rem'
                  }}>
                    <div style={{ fontWeight: 'bold', color: '#1b5e20', marginBottom: '0.5rem' }}>
                      ✓ Recipient Email Confirmed
                    </div>
                    <div style={{ color: '#2e7d32', fontSize: '0.95rem' }}>
                      Promotional gift card will be sent to: <strong>{promotionalGiftCardEmail}</strong>
                    </div>
                  </div>
                  <button
                    onClick={() => {
                      setPromotionalEmailConfirmed(false);
                    }}
                    style={{
                      width: '100%',
                      padding: '0.75rem',
                      backgroundColor: '#fff',
                      color: '#f39801',
                      border: '2px solid #f9ca24',
                      borderRadius: '4px',
                      fontSize: '1rem',
                      fontWeight: 'bold',
                      cursor: 'pointer',
                      transition: 'all 0.2s'
                    }}
                  >
                    ✏️ Change Recipient Email
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Partial Processing Notification */}
          {(() => {
            const strategy = getDeferredBookingStrategy();
            if (strategy.strategy === 'partial') {
              const composition = analyzeCartComposition();
              const partialTotals = calculatePartialTotals();
              return (
                <div style={{
                  backgroundColor: '#e3f2fd',
                  border: '2px solid #2196f3',
                  borderRadius: '8px',
                  padding: '1.5rem',
                  marginBottom: '2rem',
                  textAlign: 'center'
                }}>
                  <h3 style={{ color: '#1565c0', marginBottom: '1rem', fontSize: '1.2rem' }}>
                    🔄 Partial Order Processing
                  </h3>
                  <div style={{ color: '#1976d2', marginBottom: '1rem' }}>
                    <strong>Today's Payment:</strong> ${partialTotals.processableTotal.toFixed(2)}
                  </div>
                  <div style={{ fontSize: '0.9rem', color: '#1565c0', marginBottom: '0.5rem' }}>
                    ✅ <strong>Processing Now:</strong> {composition.giftCardItems.length} gift card(s) + {composition.membershipItems.length} membership(s)
                  </div>
                  <div style={{ fontSize: '0.9rem', color: '#1565c0', marginBottom: '1rem' }}>
                    📞 <strong>Requires Call:</strong> {composition.rentalItems.length} rental item(s) - ${partialTotals.rentalTotal.toFixed(2)}
                  </div>
                  <div style={{ 
                    backgroundColor: '#fff3e0',
                    padding: '0.8rem',
                    borderRadius: '4px',
                    fontSize: '0.85rem',
                    color: '#f57c00'
                  }}>
                    Your gift cards and memberships will be processed immediately. 
                    For rental items, please call <strong>(803) 221-0466</strong> to complete booking.
                  </div>
                </div>
              );
            }
            return null;
          })()}

          {/* Tip Your Driver Section */}
          {!requiresPhoneCall && !actualAmountPaid && (
            <div style={{ 
              marginBottom: '2rem',
              padding: '1rem',
              backgroundColor: '#f0f8ff',
              border: '2px solid #4a90e2',
              borderRadius: '8px'
            }}>
              <h3 style={{ marginBottom: '1rem', color: '#2c5aa0' }}>Tip Your Driver?</h3>
              <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
                <label htmlFor="tip-amount" style={{ fontWeight: '500', color: '#333' }}>
                  Show your appreciation:
                </label>
                <select
                  id="tip-amount"
                  value={tipAmount}
                  onChange={(e) => setTipAmount(parseFloat(e.target.value))}
                  style={{
                    padding: '0.5rem',
                    borderRadius: '4px',
                    border: '1px solid #4a90e2',
                    fontSize: '1rem',
                    cursor: 'pointer',
                    backgroundColor: 'white'
                  }}
                >
                  <option value={0}>No Tip</option>
                  <option value={5}>$5</option>
                  <option value={10}>$10</option>
                  <option value={20}>$20</option>
                </select>
                {tipAmount > 0}
              </div>
            </div>
          )}

          {/* Event Notes Section */}
          {!requiresPhoneCall && !actualAmountPaid && (
            <div style={{ 
              marginBottom: '2rem',
              padding: '1rem',
              backgroundColor: '#fff9e6',
              border: '2px solid #ffa726',
              borderRadius: '8px'
            }}>
              <h3 style={{ marginBottom: '1rem', color: '#f57c00' }}>Event Notes (Optional)</h3>
              <div>
                <label htmlFor="event-notes" style={{ fontWeight: '500', color: '#333', display: 'block', marginBottom: '0.5rem' }}>
                  Any special instructions or notes about your event?
                </label>
                <textarea
                  id="event-notes"
                  value={eventNotes}
                  onChange={(e) => {
                    const value = e.target.value;
                    if (value.length <= 500) {
                      setEventNotes(value);
                    }
                  }}
                  maxLength={500}
                  placeholder="Add any special instructions, setup preferences, or notes for the event..."
                  style={{
                    width: '100%',
                    minHeight: '100px',
                    padding: '0.75rem',
                    borderRadius: '4px',
                    border: '1px solid #ffa726',
                    fontSize: '1rem',
                    fontFamily: 'inherit',
                    resize: 'vertical',
                    backgroundColor: 'white'
                  }}
                />
                <div style={{ 
                  marginTop: '0.5rem', 
                  fontSize: '0.875rem', 
                  color: '#666',
                  textAlign: 'right'
                }}>
                  {eventNotes.length}/500 characters
                </div>
              </div>
            </div>
          )}

          {/* Already Paid Deposit Section */}
          {!requiresPhoneCall && actualAmountPaid && actualAmountPaid > 0 && (
            <div style={{ 
              marginBottom: '2rem',
              padding: '1rem',
              backgroundColor: '#e3f2fd',
              border: '2px solid #2196F3',
              borderRadius: '8px'
            }}>
              <h3 style={{ marginBottom: '0.5rem', color: '#1976d2' }}>✅ Deposit Already Paid</h3>
              <div style={{ fontSize: '1.1rem', fontWeight: 'bold', color: '#1565c0' }}>
                ${actualAmountPaid.toFixed(2)}
              </div>
              <div style={{ fontSize: '0.9rem', color: '#666', marginTop: '0.5rem' }}>
                Remaining balance: ${(parseFloat(calculateTotalAmount()) - actualAmountPaid).toFixed(2)}
              </div>
            </div>
          )}

          {/* Wallet Section */}
          {!requiresPhoneCall && userWallet && userWallet.balance > 0 && (
            <div style={{ 
              marginBottom: '2rem',
              padding: '1rem',
              backgroundColor: '#e8f5e8',
              border: '2px solid #4CAF50',
              borderRadius: '8px'
            }}>
              <h3 style={{ marginBottom: '1rem', color: '#2e7d32' }}>💰 Wallet Balance</h3>
              <div style={{ 
                display: 'flex', 
                alignItems: 'center', 
                justifyContent: 'space-between',
                marginBottom: '1rem'
              }}>
                <div>
                  <div style={{ fontSize: '1.2rem', fontWeight: 'bold', color: '#2e7d32' }}>
                    Available: ${userWallet.balance.toFixed(2)}
                  </div>
                  {useWalletFirst && (
                    <div style={{ fontSize: '0.9rem', color: '#666', marginTop: '0.5rem' }}>
                      Applied: ${walletAppliedAmount.toFixed(2)} | 
                      PayPal: ${calculatePayPalAmount().toFixed(2)}
                    </div>
                  )}
                </div>
                <label style={{ 
                  display: 'flex', 
                  alignItems: 'center', 
                  cursor: 'pointer',
                  fontSize: '1rem',
                  color: '#2e7d32',
                  fontWeight: '600'
                }}>
                  <input
                    type="checkbox"
                    checked={useWalletFirst}
                    onChange={(e) => setUseWalletFirst(e.target.checked)}
                    style={{ 
                      marginRight: '0.5rem',
                      transform: 'scale(1.2)'
                    }}
                  />
                  Use Wallet First
                </label>
              </div>
              {useWalletFirst && (() => {
                const totalPayment = parseFloat(paymentType === 'deposit' ? calculateDepositAmount() : calculateTotalAmount());
                const alreadyPaid = actualAmountPaid || 0;
                const remainingAmount = Math.max(0, totalPayment - alreadyPaid);
                return walletAppliedAmount >= remainingAmount;
              })() && (
                <div style={{ 
                  padding: '1rem',
                  backgroundColor: '#c8e6c9',
                  borderRadius: '4px',
                  textAlign: 'center',
                  fontWeight: 'bold',
                  color: '#1b5e20'
                }}>
                  🎉 Order fully covered by wallet! No additional payment needed.
                </div>
              )}
            </div>
          )}

          {shouldRequirePrePaymentAuthorizationHold() && !authorizationHoldCompleted && renderPrePaymentAuthorizationHold()}

          {/* PayPal Payment */}
          {!requiresPhoneCall && (
            <div style={{ marginBottom: '2rem' }}>
              <h3 style={{ marginBottom: '1rem', color: '#333' }}>
                {useWalletFirst && calculatePayPalAmount() > 0 ? 'Complete Remaining Payment' : 'Complete Payment'}
              </h3>
              
              {/* Show wallet-only completion button if fully covered */}
              {useWalletFirst && calculatePayPalAmount() <= 0 && (!shouldRequirePrePaymentAuthorizationHold() || authorizationHoldCompleted) && (
                <>
                  {/* Show warning message if BOGO is active but email not confirmed */}
                  {isBogoGiftCardActive && cart.some(item => item.isGiftCard) && !promotionalEmailConfirmed ? (
                    <div style={{ 
                      padding: '2rem', 
                      backgroundColor: '#fff9c4', 
                      borderRadius: '8px',
                      border: '2px solid #f9ca24',
                      textAlign: 'center'
                    }}>
                      <div style={{ fontSize: '1.2rem', marginBottom: '1rem', color: '#f39801', fontWeight: 'bold' }}>
                        ⚠️ Confirmation Required
                      </div>
                      <p style={{ margin: 0, color: '#8c6d00', fontSize: '1rem' }}>
                        Please confirm the recipient email address for the promotional gift card above before proceeding to payment.
                      </p>
                    </div>
                  ) : (
                    <div style={{ 
                      textAlign: 'center',
                      padding: '2rem',
                      backgroundColor: '#e8f5e8',
                      borderRadius: '8px',
                      border: '2px solid #4CAF50'
                    }}>
                      <div style={{ 
                        fontSize: '1.3rem', 
                        color: '#2e7d32',
                        marginBottom: '1rem',
                        fontWeight: 'bold'
                      }}>
                        🎉 Order fully covered by wallet balance!
                      </div>
                      <button
                        onClick={async () => {
                          // Process wallet-only payment
                          await onWalletOnlyPayment();
                        }}
                        disabled={processingPayment || (shouldRequirePrePaymentAuthorizationHold() && !authorizationHoldCompleted)}
                        style={{
                          backgroundColor: '#4CAF50',
                          color: 'white',
                          border: 'none',
                          padding: '1rem 2rem',
                          borderRadius: '8px',
                          fontSize: '1.1rem',
                          fontWeight: 'bold',
                          cursor: (processingPayment || (shouldRequirePrePaymentAuthorizationHold() && !authorizationHoldCompleted)) ? 'not-allowed' : 'pointer',
                          opacity: (processingPayment || (shouldRequirePrePaymentAuthorizationHold() && !authorizationHoldCompleted)) ? 0.6 : 1,
                          boxShadow: '0 4px 8px rgba(76, 175, 80, 0.3)'
                        }}
                      >
                        {(shouldRequirePrePaymentAuthorizationHold() && !authorizationHoldCompleted) ? 'Authorize Hold First' : 'Complete Order with Wallet'}
                      </button>
                    </div>
                  )}
                </>
              )}
              
              {/* Hide payment options if booking is deferred or if deposit was already paid */}
              {!isDeferredBooking && !actualAmountPaid && (
                <div>
                  {/* Payment Type Selection */}
                  <div style={{ 
                    marginBottom: '2rem', 
                    padding: '1rem', 
                    backgroundColor: '#f8f9fa', 
                    borderRadius: '4px',
                    border: '1px solid #dee2e6'
                  }}>
                    <h4 style={{ margin: '0 0 1rem 0', color: '#333' }}>Choose Payment Option:</h4>
                
                <div className="payment-options-container">
                  <label style={{ 
                    display: 'flex', 
                    alignItems: 'center', 
                    gap: '0.5rem',
                    cursor: 'pointer',
                    padding: '1rem',
                    border: paymentType === 'full' ? '2px solid #28a745' : '2px solid #ddd',
                    borderRadius: '4px',
                    backgroundColor: paymentType === 'full' ? '#f8fff8' : '#fff',
                    flex: hasInflatables() ? 1 : 'auto'
                  }}>
                    <input
                      type="radio"
                      name="paymentType"
                      value="full"
                      checked={paymentType === 'full'}
                      onChange={() => {
                        setPaymentType('full');
                      }}
                      style={{ margin: 0 }}
                    />
                    <div>
                      <div style={{ fontWeight: 'bold', color: '#333' }}>Full Payment</div>
                      <div style={{ color: '#666', fontSize: '0.9rem' }}>
                        {useWalletFirst && userWallet && userWallet.balance > 0 ? (
                          <>
                            Total: ${calculateTotalAmount()}{' '}
                            {calculateWalletApplicableAmount() > 0 && (
                              <span style={{ color: '#2e7d32' }}>
                                (Wallet: ${Math.min(userWallet.balance, parseFloat(calculateTotalAmount())).toFixed(2)}, 
                                PayPal: ${Math.max(0, parseFloat(calculateTotalAmount()) - Math.min(userWallet.balance, parseFloat(calculateTotalAmount()))).toFixed(2)})
                              </span>
                            )}
                          </>
                        ) : (
                          `Pay ${calculateTotalAmount()} - Booking confirmed immediately`
                        )}
                      </div>
                    </div>
                  </label>
                  
                  {/* Only show deposit option if there are inflateables and it's not partial processing */}
                  {(() => {
                    const strategy = getDeferredBookingStrategy();
                    const hasInflatablesInCart = hasInflatables();
                    
                    // Don't show deposit option for partial processing (gift cards/memberships are always paid in full)
                    return !paymentBooking && hasInflatablesInCart && strategy.strategy !== 'partial';
                  })() && (
                    <label style={{ 
                      display: 'flex', 
                      alignItems: 'center', 
                      gap: '0.5rem',
                      cursor: 'pointer',
                      padding: '1rem',
                      border: paymentType === 'deposit' ? '2px solid #28a745' : '2px solid #ddd',
                      borderRadius: '4px',
                      backgroundColor: paymentType === 'deposit' ? '#f8fff8' : '#fff',
                      flex: 1
                    }}>
                      <input
                        type="radio"
                        name="paymentType"
                        value="deposit"
                        checked={paymentType === 'deposit'}
                        onChange={() => {
                          setPaymentType('deposit');
                        }}
                        style={{ margin: 0 }}
                      />
                      <div>
                        <div style={{ fontWeight: 'bold', color: '#333' }}>50% Deposit</div>
                        <div style={{ color: '#666', fontSize: '0.9rem' }}>
                          {useWalletFirst && userWallet && userWallet.balance > 0 ? (
                            <>
                              Deposit: ${calculateDepositAmount()}{' '}
                              {calculateWalletApplicableAmount() > 0 && (
                                <span style={{ color: '#2e7d32' }}>
                                  (Wallet: ${Math.min(userWallet.balance, parseFloat(calculateDepositAmount())).toFixed(2)}, 
                                  PayPal: ${Math.max(0, parseFloat(calculateDepositAmount()) - Math.min(userWallet.balance, parseFloat(calculateDepositAmount()))).toFixed(2)})
                                </span>
                              )}
                              <br />
                              Remaining: ${calculateRemainingBalance()} before event
                            </>
                          ) : (
                            `Pay ${calculateDepositAmount()} now, ${calculateRemainingBalance()} before event`
                          )}
                        </div>
                      </div>
                    </label>
                  )}
                </div>
                
                {paymentType === 'deposit' && (
                  <div style={{ 
                    padding: '0.75rem', 
                    backgroundColor: '#fff3cd', 
                    border: '1px solid #ffeaa7',
                    borderRadius: '4px',
                    fontSize: '0.9rem',
                    color: '#856404'
                  }}>
                    <strong>Deposit Information:</strong> Your booking will be secured with this deposit. 
                    The remaining balance of ${calculateRemainingBalance()} must be paid before your event date.
                  </div>
                )}
              </div>
            </div>
          )}
              
              {processingPayment && (
                <div style={{ 
                  padding: '1rem', 
                  backgroundColor: '#e3f2fd', 
                  borderRadius: '4px', 
                  marginBottom: '1rem',
                  textAlign: 'center'
                }}>
                  <p style={{ margin: 0, color: '#1976d2' }}>Processing payment...</p>
                </div>
              )}
              
              {/* Save card information checkbox */}
              {(!useWalletFirst || calculatePayPalAmount() > 0) && (!shouldRequirePrePaymentAuthorizationHold() || authorizationHoldCompleted) && (
                <div style={{
                  padding: '1rem',
                  backgroundColor: '#f8f9fa',
                  borderRadius: '8px',
                  border: '1px solid #dee2e6',
                  marginBottom: '1rem',
                  textAlign: 'center'
                }}>
                  <label style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.5rem',
                    cursor: 'pointer',
                    fontSize: '0.95rem',
                    color: '#333'
                  }}>
                    <input
                      type="checkbox"
                      checked={saveCardInfo}
                      onChange={(e) => setSaveCardInfo(e.target.checked)}
                      style={{
                        width: '18px',
                        height: '18px',
                        cursor: 'pointer'
                      }}
                    />
                    <span>Save card info for faster checkout</span>
                  </label>
                  <div style={{
                    fontSize: '0.8rem',
                    color: '#666',
                    marginTop: '0.25rem'
                  }}>
                    Your payment information will be securely stored (max 5 cards)
                  </div>
                </div>
              )}
              
              {/* Only show PayPal buttons if there's an amount to pay via PayPal */}
              {/* Always show PayPal buttons if there's an amount to pay via PayPal */}
              {(!useWalletFirst || calculatePayPalAmount() > 0) && (!shouldRequirePrePaymentAuthorizationHold() || authorizationHoldCompleted) && (
                <>
                  {/* Show warning message if BOGO is active but email not confirmed */}
                  {isBogoGiftCardActive && cart.some(item => item.isGiftCard) && !promotionalEmailConfirmed ? (
                    <div style={{ 
                      padding: '2rem', 
                      backgroundColor: '#fff9c4', 
                      borderRadius: '8px',
                      border: '2px solid #f9ca24',
                      textAlign: 'center'
                    }}>
                      <div style={{ fontSize: '1.2rem', marginBottom: '1rem', color: '#f39801', fontWeight: 'bold' }}>
                        ⚠️ Confirmation Required
                      </div>
                      <p style={{ margin: 0, color: '#8c6d00', fontSize: '1rem' }}>
                        Please confirm the recipient email address for the promotional gift card above before proceeding to payment.
                      </p>
                    </div>
                  ) : (
                    <div style={{ 
                      display: 'flex', 
                      flexDirection: 'column',
                      gap: '1rem',
                      width: '100%',
                      maxWidth: '500px',
                      margin: '0 auto'
                    }}>
                      <PayPalScriptProvider
                        key={`paypal-checkout-capture-${pendingBookingId || 'new'}-${calculatePayPalAmount()}`}
                        options={{
                        clientId: "AWT5np0jyr8BIdzyJvoWm0X9158l2F0l0rPjE6q925D5VnZVix4uwDRSivBe8Vs4sjCO8Hu-io5mSxM0", // Your PayPal sandbox client ID
                        currency: "USD",
                        intent: "capture",
                        dataNamespace: "paypalCheckoutCapture",
                        components: "buttons,funding-eligibility",
                        "enable-funding": "card,paylater,venmo",
                        "disable-funding": ""
                      }}>
                        {/* Credit/Debit Card Button */}
                        <div style={{ width: '100%' }}>
                          <PayPalButtons
                            style={{ 
                              layout: "vertical",
                              color: "black",
                              shape: "rect",
                              label: "pay",
                              height: 45,
                          tagline: false
                        }}
                        fundingSource="card"
                        createOrder={createPayPalOrder}
                        onApprove={onPayPalApprove}
                        onError={onPayPalError}
                        disabled={processingPayment}
                        forceReRender={[calculatePayPalAmount()]}
                      />
                    </div>
                    
                    {/* PayPal Button */}
                    <div style={{ width: '100%' }}>
                      <PayPalButtons
                        style={{ 
                          layout: "vertical",
                          color: "gold",
                          shape: "rect",
                          label: "paypal",
                          height: 45,
                          tagline: false
                        }}
                        fundingSource="paypal"
                        createOrder={createPayPalOrder}
                        onApprove={onPayPalApprove}
                        onError={onPayPalError}
                        disabled={processingPayment}
                        forceReRender={[calculatePayPalAmount()]}
                      />
                    </div>
                    
                    {/* Venmo Button */}
                    <div style={{ width: '100%' }}>
                      <PayPalButtons
                        style={{ 
                          layout: "vertical",
                          color: "blue",
                          shape: "rect",
                          label: "pay",
                          height: 45,
                          tagline: false
                        }}
                        fundingSource="venmo"
                        createOrder={createPayPalOrder}
                        onApprove={onPayPalApprove}
                        onError={onPayPalError}
                        disabled={processingPayment}
                        forceReRender={[calculatePayPalAmount()]}
                      />
                    </div>
                  </PayPalScriptProvider>
                </div>
                  )}
                </>
              )}
            </div>
          )}
            </>
          )}
        </div>
      )}
        
        {/* Show message for deferred bookings */}
        {isDeferredBooking && (
            <div style={{
              backgroundColor: '#fff3cd',
              border: '2px solid #ffc107',
              borderRadius: '8px',
              padding: '2rem',
              marginBottom: '2rem',
              textAlign: 'center'
            }}>
              <h3 style={{ color: '#856404', marginBottom: '1rem' }}>
                ⏰ Payment Not Available for Deferred Bookings
              </h3>
              <p style={{ color: '#856404', marginBottom: '1rem' }}>
                This booking was deferred due to same-day booking rules. You must call us to complete the payment.
              </p>
              <div style={{
                backgroundColor: '#fff',
                border: '2px solid #28a745',
                borderRadius: '8px',
                padding: '1rem',
                marginBottom: '1rem'
              }}>
                <strong style={{ color: '#155724', fontSize: '1.2rem' }}>📞 Call: (803) 221-0466</strong>
              </div>
              <p style={{ color: '#856404', fontSize: '0.9rem', fontStyle: 'italic' }}>
                Our team will process your payment over the phone and confirm your booking.
              </p>
            </div>
          )}
          
          <div className="checkout-navigation-buttons">
            {!isDeferredBooking && !actualAmountPaid && (
              <button
                className="btn-back"
                id="btn-back-contract"
                onClick={goToPreviousStep}
                disabled={processingPayment}
              >
                ← Back to Contract
              </button>
            )}
          </div>
        </div>

      {currentStep === 'payment' && paymentCompleted && (!authorizationHoldRequired || authorizationHoldCompleted) && (
        <div style={{ 
          backgroundColor: 'white', 
          padding: '2rem', 
          borderRadius: '8px', 
          marginBottom: '2rem',
          boxShadow: '0 2px 4px rgba(0,0,0,0.1)',
          textAlign: 'center'
        }}>
          <h2 style={{ marginBottom: '1rem', color: '#28a745' }}>✅ Payment Successful!</h2>
          <p style={{ fontSize: '1.1rem', marginBottom: '1rem', color: '#333' }}>
            Thank you for your order! Your payment has been processed and your rental contract has been saved.
          </p>
          <div style={{ 
            padding: '1rem', 
            backgroundColor: '#f8f9fa', 
            borderRadius: '4px',
            marginBottom: '1rem'
          }}>
            <p style={{ margin: '0.5rem 0', color: '#666' }}>
              <strong>Payment ID:</strong> {paymentId}
            </p>
            <p style={{ margin: '0.5rem 0', color: '#666' }}>
              <strong>Total Paid:</strong> ${(() => {
                const result = calculateActualAmountPaid();
                return result;
              })()}
            </p>
          </div>
          
          {/* Display generated gift card codes */}
          {generatedGiftCards.length > 0 && (
            <div style={{ 
              marginTop: '1.5rem',
              marginBottom: '1.5rem',
              textAlign: 'left'
            }}>
              <h3 style={{ 
                marginBottom: '1rem', 
                color: '#333',
                textAlign: 'center',
                borderBottom: '2px solid #28a745',
                paddingBottom: '0.5rem'
              }}>
                🎁 Your Gift Card Codes
              </h3>
              
              {/* Purchased Gift Cards */}
              {generatedGiftCards.filter(gc => !gc.isPromotional).length > 0 && (
                <div style={{
                  backgroundColor: '#e8f5e9',
                  border: '2px solid #4CAF50',
                  borderRadius: '8px',
                  padding: '1rem',
                  marginBottom: '1rem'
                }}>
                  <h4 style={{ 
                    marginTop: 0, 
                    marginBottom: '0.75rem',
                    color: '#2e7d32'
                  }}>
                    💳 Purchased Gift Cards
                  </h4>
                  {generatedGiftCards
                    .filter(gc => !gc.isPromotional)
                    .map((giftCard, index) => (
                      <div key={index} style={{
                        backgroundColor: 'white',
                        border: '1px solid #4CAF50',
                        borderRadius: '4px',
                        padding: '0.75rem',
                        marginBottom: '0.5rem',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center'
                      }}>
                        <div>
                          <strong style={{ fontSize: '1.1rem', color: '#2e7d32' }}>
                            {giftCard.code}
                          </strong>
                          <span style={{ marginLeft: '1rem', color: '#666' }}>
                            ${giftCard.value.toFixed(2)}
                          </span>
                        </div>
                        <button
                          onClick={() => {
                            navigator.clipboard.writeText(giftCard.code);
                            notifications.show({
                              title: 'Copied!',
                              message: 'Gift card code copied to clipboard',
                              color: 'green',
                              autoClose: 2000
                            });
                          }}
                          style={{
                            backgroundColor: '#4CAF50',
                            color: 'white',
                            border: 'none',
                            padding: '0.5rem 1rem',
                            borderRadius: '4px',
                            cursor: 'pointer',
                            fontSize: '0.9rem'
                          }}
                        >
                          📋 Copy
                        </button>
                      </div>
                    ))}
                </div>
              )}
              
              {/* Promotional Gift Card (BOGO) */}
              {generatedGiftCards.filter(gc => gc.isPromotional).length > 0 && (
                <div style={{
                  backgroundColor: '#fff3e0',
                  border: '2px solid #f9ca24',
                  borderRadius: '8px',
                  padding: '1rem'
                }}>
                  <h4 style={{ 
                    marginTop: 0, 
                    marginBottom: '0.75rem',
                    color: '#f57f17'
                  }}>
                    🎉 Promotional Gift Card (BOGO)
                  </h4>
                  {generatedGiftCards
                    .filter(gc => gc.isPromotional)
                    .map((giftCard, index) => (
                      <div key={index}>
                        <div style={{
                          backgroundColor: 'white',
                          border: '1px solid #f9ca24',
                          borderRadius: '4px',
                          padding: '0.75rem',
                          marginBottom: '0.5rem',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center'
                        }}>
                          <div>
                            <strong style={{ fontSize: '1.1rem', color: '#f57f17' }}>
                              {giftCard.code}
                            </strong>
                            <span style={{ marginLeft: '1rem', color: '#666' }}>
                              ${giftCard.value.toFixed(2)}
                            </span>
                          </div>
                          <button
                            onClick={() => {
                              navigator.clipboard.writeText(giftCard.code);
                              notifications.show({
                                title: 'Copied!',
                                message: 'Promotional code copied to clipboard',
                                color: 'yellow',
                                autoClose: 2000
                              });
                            }}
                            style={{
                              backgroundColor: '#f9ca24',
                              color: '#333',
                              border: 'none',
                              padding: '0.5rem 1rem',
                              borderRadius: '4px',
                              cursor: 'pointer',
                              fontSize: '0.9rem'
                            }}
                          >
                            📋 Copy
                          </button>
                        </div>
                        <div style={{
                          backgroundColor: '#fff8e1',
                          border: '1px solid #ffd54f',
                          borderRadius: '4px',
                          padding: '0.75rem',
                          marginTop: '0.5rem',
                          fontSize: '0.9rem',
                          color: '#f57f17'
                        }}>
                          <strong>⚠️ Important:</strong> This promotional gift card has been sent to{' '}
                          <strong>{promotionalGiftCardEmail}</strong> and cannot be used on your account.
                        </div>
                      </div>
                    ))}
                </div>
              )}
              
              <div style={{
                marginTop: '1rem',
                padding: '0.75rem',
                backgroundColor: '#e3f2fd',
                border: '1px solid #2196F3',
                borderRadius: '4px',
                fontSize: '0.9rem',
                color: '#1565c0',
                textAlign: 'center'
              }}>
                💡 <strong>Tip:</strong> Save these codes or take a screenshot! You can also find them later in your email confirmation.
              </div>
            </div>
          )}
          
          <p style={{ color: '#666' }}>
            You will receive a confirmation email shortly. We'll contact you to confirm delivery details.
          </p>
        </div>
      )}

      {/* Quantity Selection Modal */}
      {showQuantityModal && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          backgroundColor: 'rgba(0,0,0,0.5)',
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          zIndex: 1000
        }}>
          <div style={{
            backgroundColor: 'white',
            padding: '2rem',
            borderRadius: '8px',
            minWidth: '300px',
            textAlign: 'center'
          }}>
            <h3 style={{ marginBottom: '1rem' }}>Select Quantity</h3>
            <p style={{ marginBottom: '1rem', color: '#666' }}>
              How many {showQuantityModal} would you like to add?
            </p>
            {loadingAvailability ? (
              <p style={{ color: '#666', fontStyle: 'italic' }}>Checking availability...</p>
            ) : (
              <>
                {getAvailableQuantityForPartyEssentials(showQuantityModal || '') === 0 ? (
                  <p style={{ color: '#dc3545', fontWeight: 'bold' }}>
                    No more {showQuantityModal} available for your selected dates.
                  </p>
                ) : (
                  <>
                    <p style={{ fontSize: '0.9rem', color: '#666', marginBottom: '1rem' }}>
                      Available: {getAvailableQuantityForPartyEssentials(showQuantityModal || '')} {getAvailableQuantityForPartyEssentials(showQuantityModal || '') === 1 ? 'item' : 'items'}
                    </p>
                    {getQuantityOptions(showQuantityModal || '').length > 1 ? (
                      <div style={{ marginBottom: '1.5rem' }}>
                        <label htmlFor="quantity-select" style={{ 
                          display: 'block', 
                          marginBottom: '0.5rem',
                          fontWeight: 'bold',
                          color: '#333'
                        }}>
                          Quantity:
                        </label>
                        <select
                          id="quantity-select"
                          value={selectedQuantity}
                          onChange={(e) => setSelectedQuantity(parseInt(e.target.value))}
                          style={{
                            width: '100%',
                            padding: '0.75rem',
                            fontSize: '1rem',
                            border: '2px solid #ddd',
                            borderRadius: '4px',
                            backgroundColor: 'white',
                            cursor: 'pointer'
                          }}
                        >
                          {getQuantityOptions(showQuantityModal || '').map(qty => (
                            <option key={qty} value={qty}>
                              {qty}
                            </option>
                          ))}
                        </select>
                      </div>
                    ) : (
                      <p style={{ marginBottom: '1.5rem', fontSize: '1rem', color: '#333' }}>
                        Quantity: <strong>1</strong>
                      </p>
                    )}
                    <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'center' }}>
                      <button
                        id="btn-quantity-submit"
                        onClick={handleQuantitySubmit}
                        style={{
                          backgroundColor: '#28a745',
                          color: 'white',
                          border: 'none',
                          padding: '0.75rem 1.5rem',
                          borderRadius: '4px',
                          cursor: 'pointer',
                          fontSize: '1rem',
                          fontWeight: 'bold'
                        }}
                      >
                        Add to Order
                      </button>
                      <button
                        id="btn-quantity-cancel"
                        onClick={() => setShowQuantityModal(null)}
                        style={{
                          backgroundColor: '#6c757d',
                          color: 'white',
                          border: 'none',
                          padding: '0.75rem 1.5rem',
                          borderRadius: '4px',
                          cursor: 'pointer',
                          fontSize: '1rem'
                        }}
                      >
                        Cancel
                      </button>
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* Back to Cart */}
      <div className="checkout-back-shopping-container">
        <button
          id="btn-back-to-shopping"
          onClick={() => navigate("/home")}
        >
          ← Back to Shopping
        </button>
      </div>

      {/* Footer */}
      <footer className="footer">
        <div>
          <strong>Jump CSRA Party Rental</strong>
          <br />
          410 Carolina Springs Rd.
          <br />
          North Augusta, SC. 29841
        </div>
        <div>
          <a 
            href="tel:+18032210466" 
            id="phone-link"
            title="Call us now"
            rel="noopener"
          >
            803-221-0466
          </a>
          <br />
          <a 
            href="mailto:JumpCSRA@gmail.com" 
            id="email-link"
            title="Send us an email"
          >
            JumpCSRA@gmail.com
          </a>
        </div>
        <div className="social-icons">
          <a href="https://www.instagram.com/jumpcsra/" target="_blank" rel="noopener noreferrer">
            <img src="/assets/instagram-icon.avif" alt="Instagram Logo" className="footer-icons" />
          </a>
       
          <a href="https://www.facebook.com/JUMPCSRA/" target="_blank" rel="noopener noreferrer">
            <img src="/assets/fb-icon.avif" alt="Facebook Logo" className="footer-icons" />
          </a>
        </div>
      </footer>

      {/* Mobile Bottom Menu */}
      <MobileBottomMenu
        user={user}
        selectedDates={calendarDateRange}
        onCalendarClick={() => {/* No calendar action needed on checkout */}}
        cartCount={cart.reduce((sum: number, item: CartItem) => sum + item.quantity, 0)}
        cartSubtotal={cart.reduce((sum: number, item: CartItem) => sum + (item.price * item.quantity), 0)}
        onCartClick={() => navigate("/checkout")}
        onMenuClick={() => setIsProfileMenuOpen(prev => !prev)}
      />
      
      {/* Profile Menu Sidebar */}
      <ProfileMenuSidebar
        isOpen={isProfileMenuOpen}
        onClose={() => setIsProfileMenuOpen(false)}
      />
          </>
        )}
      </MantineProvider>
    </>
  );
}




