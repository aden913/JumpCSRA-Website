// Utility functions for handling database sync issues

import { getFirestore, doc, setDoc, getDoc, collection, query, where, orderBy, getDocs } from "firebase/firestore";
import { getAuth } from "firebase/auth";
import { getDatabase, ref, set, get, child, push, remove, update } from "firebase/database";

// Type definitions for new data structures
export interface BookingData {
  orderID: string;
  customerID: string;
  source?: string;
  scheduling?: unknown;
  status: 'deferred' | 'pending' | 'deposited' | 'confirmed' | 'completed' | 'cancelled';
  approved?: boolean; // For deferred bookings - indicates if admin has approved payment
  customerInfo: {
    firstName: string;
    lastName: string;
    name: string;
    email: string;
    phone?: string;
  };
  orderDetails: {
    eventDate: string;
    duration: string;
    deliveryAddress: string;
    location?: string;
    surface: string;
    surfaceLabel?: string;
    deliveryTime: string;
    items: Array<{
      name: string;
      quantity: number;
      price: number; // Original flat product price
      adjustedPrice?: number; // Price including all adjustments (duration, wet, tax, surface, time) except delivery
      captureIds?: string[]; // Track which payments funded this item (for refunds)
      discountApplied?: string; // Description of discount applied to this item (e.g., "Free item", "10% Sunday discount")
    }>;
    totalAmount: number;
    adjustmentTax?: number; // Total sales tax for the order
    adjustmentEventStart?: number; // Total early delivery charges
    adjustmentEventDuration?: number; // Late pickup fee
    adjustmentSurface?: number; // Total surface type charges
    adjustmentDelivery?: number; // Delivery cost
    notes?: string;
    discount?: {
      type: 'sunday10' | 'freeGame' | 'bogoGiftCard';
      amount: number;
      description: string;
      freeItemId?: string; // ID of the free item (for freeGame discount)
      addedGiftCards?: Array<{ name: string; value: number }>; // Gift cards added (for BOGO discount)
    };
  };
  paymentDetails: {
    totalAmount: number;
    depositAmount: number;
    subtotal?: number;
    totalPaid?: number;
    remainingBalance: number;
    paymentType: 'full' | 'deposit';
    tip: number;
    paypalOrderId?: string; // PayPal Order ID (overall order reference)
    paypalCaptureId?: string; // Capture ID (used for refunds via PayPal API)
    paypalTransactionId?: string; // Transaction ID (appears in PayPal reports/statements)
    authorizationHold?: {
      amount: number;
      currency: string;
      status: 'AUTHORIZED' | 'VOIDED' | 'CAPTURED' | 'FAILED';
      paypalOrderId?: string;
      authorizationId?: string;
      createdAt: string;
      releaseAfter?: string;
      eventEnd?: string;
      expirationTime?: string;
      reauthorizedAt?: string;
      voidedAt?: string;
      capturedAt?: string;
      paypalCaptureId?: string;
      error?: string;
      sourcePaymentOrderId?: string;
    };
    paymentStatus: 'pending' | 'completed' | 'failed';
    paymentDate?: string;
    paymentHistory?: Array<{
      paypalOrderId?: string; // PayPal Order ID
      paypalCaptureId?: string; // Capture ID for refunds
      paypalTransactionId?: string; // Transaction ID for reports
      amount: number;
      timestamp: string;
      paymentType: 'deposit' | 'full' | 'remaining_balance';
      paymentMethod: string;
    }>;
    discount?: {
      type: 'sunday10' | 'freeGame' | 'bogoGiftCard';
      amount: number;
      originalAmountBeforeDiscount: number;
    };
  };
  notes?: Array<{
    type: 'system' | 'admin' | 'customer';
    message: string;
    timestamp: string;
  }>;
  emails?: {
    depositReminder: boolean;
    eventConfirmation: boolean;
    thanks: boolean;
    rebooking: boolean;
  };
  createdAt: string;
  updatedAt: string;
}

export interface ContractData {
  contractID: string;
  orderID: string;
  customerID: string;
  agreementSections: Array<{
    id: string;
    title: string;
    content: string;
    isInitialed: boolean;
    initialedAt?: string;
    isFinePrint?: boolean;
  }>;
  signature: {
    signatureData: string;
    signedAt: string;
    signatureMethod?: string;
  } | null;
  contractDate: string;
  initials: string;
  contractStatus: 'unsigned' | 'signed';
}

// Wallet and Payment Information Types
export interface WalletTransaction {
  id: string;
  type: 'deposit' | 'withdrawal' | 'gift_card_redemption';
  amount: number;
  description: string;
  orderID?: string; // For withdrawals/purchases
  giftCardCode?: string; // For gift card redemptions
  paypalTransactionId?: string; // For deposits
  createdAt: string;
}

export interface UserWallet {
  userId: string;
  balance: number;
  transactions: WalletTransaction[];
  createdAt: string;
  updatedAt: string;
}

export interface SavedPaymentMethod {
  id: string;
  paypalVaultId: string; // PayPal vault token
  type: 'card' | 'paypal';
  lastFour?: string; // Last 4 digits for cards
  cardType?: string; // Visa, Mastercard, etc.
  expiryMonth?: string;
  expiryYear?: string;
  isDefault: boolean;
  createdAt: string;
}

export interface UserPaymentInfo {
  userId: string;
  savedPaymentMethods: SavedPaymentMethod[];
  paypalVaultId?: string; // PayPal vault customer ID for recurring billing
  paypalCustomerId?: string; // PayPal customer ID for card vaulting
  billingAddress: {
    firstName: string;
    lastName: string;
    address: string;
    city: string;
    state: string;
    zipCode: string;
    country: string;
  };
  createdAt: string;
  updatedAt: string;
}

// Booking Database Functions
export const saveBookingData = async (bookingData: BookingData): Promise<boolean> => {
  try {
    const database = getDatabase();
    const bookingsRef = ref(database, `bookings/${bookingData.orderID}`);
    const existingSnapshot = await get(bookingsRef);
    const existingBooking = existingSnapshot.exists() ? existingSnapshot.val() : null;
    const existingEmails = (existingBooking?.emails || {}) as Record<string, any>;
    const incomingEmails = (bookingData.emails || {}) as Record<string, any>;
    const mergedEmails = {
      ...existingEmails,
      ...incomingEmails,
      depositReminder: existingEmails.depositReminder === true || incomingEmails.depositReminder === true,
      eventConfirmation: existingEmails.eventConfirmation === true || incomingEmails.eventConfirmation === true,
      thanks: existingEmails.thanks === true || incomingEmails.thanks === true || incomingEmails.postEventThanks === true,
      rebooking: existingEmails.rebooking === true || incomingEmails.rebooking === true || incomingEmails.rebookingReminder === true,
      ...(existingEmails.depositReminderSentAt || incomingEmails.depositReminderSentAt ? {
        depositReminderSentAt: existingEmails.depositReminderSentAt || incomingEmails.depositReminderSentAt
      } : {}),
      ...(existingEmails.eventConfirmationSentAt || incomingEmails.eventConfirmationSentAt ? {
        eventConfirmationSentAt: existingEmails.eventConfirmationSentAt || incomingEmails.eventConfirmationSentAt
      } : {}),
      ...(existingEmails.thanksSentAt || incomingEmails.thanksSentAt ? {
        thanksSentAt: existingEmails.thanksSentAt || incomingEmails.thanksSentAt
      } : {}),
      ...(existingEmails.rebookingSentAt || incomingEmails.rebookingSentAt ? {
        rebookingSentAt: existingEmails.rebookingSentAt || incomingEmails.rebookingSentAt
      } : {})
    };
    
    // Initialize email tracking collection if it doesn't exist
    const dataToSave = {
      ...bookingData,
      updatedAt: new Date().toISOString(),
      // Initialize email tracking flags for scheduled emails
      emails: mergedEmails
    };
    
    await set(bookingsRef, dataToSave);
    console.log('✅ Booking data saved successfully to Firebase');
    return true;
  } catch (error) {
    console.error('❌ Error in saveBookingData:', error);
    console.error('Failed booking data structure:', JSON.stringify(bookingData, null, 2));
    return false;
  }
};

export const loadBookingData = async (orderID: string): Promise<BookingData | null> => {
  try {
    const database = getDatabase();
    const bookingRef = ref(database, `bookings/${orderID}`);
    const snapshot = await get(bookingRef);
    
    if (snapshot.exists()) {
      const booking = snapshot.val() as BookingData;
      const history = booking.paymentDetails?.paymentHistory;
      if (history && !Array.isArray(history)) booking.paymentDetails.paymentHistory = Object.values(history);
      return booking;
    } else {
      return null;
    }
  } catch (error) {
    // Debug error removed
    return null;
  }
};

export const updateBookingStatus = async (orderID: string, status: 'deferred' | 'pending' | 'deposited' | 'confirmed' | 'completed' | 'cancelled'): Promise<boolean> => {
  try {
    const database = getDatabase();
    const statusRef = ref(database, `bookings/${orderID}/status`);
    const updatedAtRef = ref(database, `bookings/${orderID}/updatedAt`);
    
    await set(statusRef, status);
    await set(updatedAtRef, new Date().toISOString());
    
    return true;
  } catch (error) {
    // Debug error removed
    return false;
  }
};

// Contract Database Functions
export const saveContractData = async (contractData: ContractData): Promise<boolean> => {
  try {
    const database = getDatabase();
    const contractsRef = ref(database, `contracts/${contractData.contractID}`);
    
    await set(contractsRef, contractData);
    return true;
  } catch (error) {
    // Debug error removed
    return false;
  }
};

export const loadContractData = async (contractID: string): Promise<ContractData | null> => {
  try {
    const database = getDatabase();
    const contractRef = ref(database, `contracts/${contractID}`);
    const snapshot = await get(contractRef);
    
    if (snapshot.exists()) {
      return snapshot.val() as ContractData;
    } else {
      return null;
    }
  } catch (error) {
    // Debug error removed
    return null;
  }
};

export const loadContractByOrderID = async (orderID: string): Promise<ContractData | null> => {
  try {
    const database = getDatabase();
    const contractsRef = ref(database, 'contracts');
    const snapshot = await get(contractsRef);
    
    if (snapshot.exists()) {
      const contracts = snapshot.val();
      const matching = Object.values(contracts as Record<string, ContractData>)
        .filter(contract => contract.orderID === orderID);
      return matching.find(contract => contract.contractStatus !== 'unsigned' && contract.signature?.signatureData?.trim())
        ?? matching[0] ?? null;
    }
    
    return null;
  } catch (error) {
    // Debug error removed
    return null;
  }
};

export const updateContractStatus = async (contractID: string, contractStatus: 'unsigned' | 'signed'): Promise<boolean> => {
  try {
    const database = getDatabase();
    const statusRef = ref(database, `contracts/${contractID}/contractStatus`);
    
    await set(statusRef, contractStatus);
    return true;
  } catch (error) {
    // Debug error removed
    return false;
  }
};

// Utility function to generate unique IDs
export const generateOrderID = (): string => {
  return Date.now().toString() + Math.random().toString(36).substr(2, 9);
};

export const generateContractID = (): string => {
  return 'CONTRACT_' + Date.now().toString() + Math.random().toString(36).substr(2, 9);
};

// Check if there's pending user data that needs to be synced to Firestore
export const checkPendingUserSync = async () => {
  const auth = getAuth();
  const user = auth.currentUser;
  
  if (!user) return false;
  
  const pendingData = localStorage.getItem('pendingUserData');
  if (!pendingData) return false;
  
  try {
    const userData = JSON.parse(pendingData);
    
    // Verify this is the same user
    if (userData.uid !== user.uid) {
      localStorage.removeItem('pendingUserData');
      return false;
    }

    const db = getFirestore();
    const userRef = doc(db, "users", user.uid);
    
    // Extract firstName and lastName from displayName
    const displayName = userData.displayName || "";
    const nameParts = displayName.split(' ');
    const firstName = nameParts[0] || "";
    const lastName = nameParts.slice(1).join(' ') || "";

    // Try to sync the data
    await setDoc(
      userRef,
      {
        firstName,
        lastName,
        name: displayName,
        email: userData.email || "",
        uid: userData.uid,
        emailVerified: userData.emailVerified || false,
        createdAt: new Date(userData.timestamp).toISOString(),
        lastUpdated: new Date().toISOString(),
        syncedAt: new Date().toISOString()
      },
      { merge: true }
    );
    
    localStorage.removeItem('pendingUserData');
    
    return true;
  } catch (error: any) {
    // Debug error removed
    
    if (error.code === 'permission-denied') {
    }
    
    return false;
  }
};

// Test database connectivity
export const testDatabaseAccess = async () => {
  const auth = getAuth();
  const user = auth.currentUser;
  
  if (!user) {
    return { success: false, error: 'No authenticated user' };
  }
  
  try {
    const db = getFirestore();
    const userRef = doc(db, "users", user.uid);
    
    // Test read access
    await getDoc(userRef);
    
    // Test write access
    await setDoc(
      userRef,
      { testTimestamp: new Date().toISOString() },
      { merge: true }
    );
    
    return { success: true, message: 'Full database access available' };
    
  } catch (error: any) {
    // Debug error removed
    
    return { 
      success: false, 
      error: error.code,
      message: error.code === 'permission-denied' 
        ? 'Database rules need to be updated' 
        : `Database error: ${error.message}`
    };
  }
};

// Booking Status Logic Functions
export const isBookingWithinTwoDays = (eventDate: string): boolean => {
  try {
    const today = new Date();
    const bookingDate = new Date(eventDate);
    const twoDaysFromNow = new Date(today);
    twoDaysFromNow.setDate(today.getDate() + 2);
    
    // Reset time to start of day for accurate comparison
    today.setHours(0, 0, 0, 0);
    bookingDate.setHours(0, 0, 0, 0);
    twoDaysFromNow.setHours(23, 59, 59, 999);
    
    return bookingDate >= today && bookingDate <= twoDaysFromNow;
  } catch (error) {
    // Debug error removed
    return false;
  }
};

export const isBookingPastEventDate = (eventDate: string): boolean => {
  try {
    const today = new Date();
    const bookingDate = new Date(eventDate);
    
    // Set today to end of day and booking date to end of day for comparison
    today.setHours(23, 59, 59, 999);
    bookingDate.setHours(23, 59, 59, 999);
    
    return today > bookingDate;
  } catch (error) {
    // Debug error removed
    return false;
  }
};

export const determineInitialBookingStatus = (eventDate: string, isContractSigned: boolean, depositAmount: number, totalAmount: number, isGiftCardOnly: boolean = false): 'deferred' | 'pending' | 'deposited' | 'confirmed' => {
  // Gift card only purchases are always confirmed when payment is complete
  if (isGiftCardOnly && depositAmount >= totalAmount) {
    return 'confirmed';
  }
  
  // Check if booking is within 2 days and contract is signed
  if (isContractSigned && isBookingWithinTwoDays(eventDate)) {
    return 'deferred';
  }
  
  // Check payment status if contract is signed and not within 2 days
  if (isContractSigned && !isBookingWithinTwoDays(eventDate)) {
    if (depositAmount >= totalAmount) {
      // Full payment made
      return 'confirmed';
    } else if (depositAmount > 0) {
      // Deposit made (50% payment)
      return 'pending';
    }
  }
  
  // Default case - this shouldn't happen in normal flow since bookings 
  // are only saved after contract signing, but included for safety
  return 'deferred';
};

export const updateBookingStatusBasedOnPayment = async (orderID: string, depositAmount: number, totalAmount: number): Promise<boolean> => {
  try {
    
    // Load existing booking to get event date and other details
    const bookingData = await loadBookingData(orderID);
    if (!bookingData) {
      // Debug error removed
      return false;
    }

    // Parse event date from orderDetails.eventDate (format: "MM/DD/YYYY - MM/DD/YYYY")
    const eventDateString = bookingData.orderDetails.eventDate.split(' - ')[0];
    
    // Check if this is a gift card only order
    const isGiftCardOnly = bookingData.orderDetails.items.every(item => 
      item.name.toLowerCase().includes('gift card') || 
      item.name.toLowerCase().includes('giftcard')
    );

    let newStatus: 'deferred' | 'pending' | 'deposited' | 'confirmed';
    
    // Gift card only orders are always confirmed when payment is complete
    if (isGiftCardOnly && depositAmount >= totalAmount) {
      newStatus = 'confirmed';
    } else if (bookingData.status === 'deferred') {
      // If booking was deferred, it should move to deposited or confirmed based on payment
      if (depositAmount >= totalAmount) {
        newStatus = 'confirmed'; // Full payment
      } else if (depositAmount > 0) {
        newStatus = 'deposited'; // Deposit payment - committed but not fully paid
      } else {
        newStatus = 'deferred'; // No payment yet
      }
    } else {
      // For non-deferred bookings, determine status based on payment
      if (depositAmount >= totalAmount) {
        newStatus = 'confirmed'; // Full payment
      } else if (depositAmount > 0) {
        newStatus = 'deposited'; // Deposit payment - committed but not fully paid
      } else {
        // This shouldn't happen - bookings should have payment when this is called
        newStatus = bookingData.status as 'deposited' | 'confirmed';
      }
    }

    // Update booking status and payment details
    const database = getDatabase();
    
    await set(ref(database, `bookings/${orderID}/status`), newStatus);
    await set(ref(database, `bookings/${orderID}/paymentDetails/depositAmount`), depositAmount);
    await set(ref(database, `bookings/${orderID}/paymentDetails/remainingBalance`), totalAmount - depositAmount);
    
    // Update payment status based on whether full payment is complete
    if (depositAmount >= totalAmount) {
      // Full payment complete
      await set(ref(database, `bookings/${orderID}/paymentDetails/paymentStatus`), 'completed');
      await set(ref(database, `bookings/${orderID}/paymentDetails/paymentDate`), new Date().toISOString());
    } else if (depositAmount > 0) {
      // Partial payment (deposit) completed
      await set(ref(database, `bookings/${orderID}/paymentDetails/paymentStatus`), 'completed');
      await set(ref(database, `bookings/${orderID}/paymentDetails/paymentDate`), new Date().toISOString());
    }
    
    await set(ref(database, `bookings/${orderID}/updatedAt`), new Date().toISOString());
    
    // Debug log removed
    
    return true;
  } catch (error) {
    // Debug error removed
    // Debug error removed
    return false;
  }
};

// Function to check and update completed bookings (to be run as a scheduled job)
export const checkAndMarkCompletedBookings = async (): Promise<number> => {
  try {
    const database = getDatabase();
    const bookingsRef = ref(database, 'bookings');
    const snapshot = await get(bookingsRef);
    
    if (!snapshot.exists()) {
      return 0;
    }
    
    const bookings = snapshot.val();
    let updatedCount = 0;
    
    for (const orderID in bookings) {
      const booking = bookings[orderID] as BookingData;
      
      // Only update confirmed bookings that are past their event date
      if (booking.status === 'confirmed') {
        const eventDateString = booking.orderDetails.eventDate.split(' - ')[0]; // Get start date
        
        if (isBookingPastEventDate(eventDateString)) {
          await updateBookingStatus(orderID, 'completed');
          updatedCount++;
        }
      }
    }
    
    return updatedCount;
  } catch (error) {
    // Debug error removed
    return 0;
  }
};

// Get user data (from Firestore or localStorage fallback)
export const getUserData = async () => {
  const auth = getAuth();
  const user = auth.currentUser;
  
  if (!user) return null;
  
  try {
    // Try to get from Firestore first
    const db = getFirestore();
    const userRef = doc(db, "users", user.uid);
    const userDoc = await getDoc(userRef);
    
    if (userDoc.exists()) {
      return userDoc.data();
    }
  } catch (error: any) {
  }
  
  // Fallback to localStorage
  const pendingData = localStorage.getItem('pendingUserData');
  if (pendingData) {
    try {
      const userData = JSON.parse(pendingData);
      if (userData.uid === user.uid) {
        
        // Extract firstName and lastName from displayName
        const displayName = userData.displayName || "";
        const nameParts = displayName.split(' ');
        const firstName = nameParts[0] || "";
        const lastName = nameParts.slice(1).join(' ') || "";
        
        return {
          firstName,
          lastName,
          name: displayName,
          email: userData.email || "",
          uid: userData.uid,
          emailVerified: userData.emailVerified || false,
          source: 'localStorage'
        };
      }
    } catch (error) {
      // Debug error removed
    }
  }
  
  return null;
};

// Wallet Database Functions
export const createUserWallet = async (userId: string): Promise<boolean> => {
  try {
    const firestore = getFirestore();
    const walletRef = doc(firestore, 'wallets', userId);
    
    const newWallet: UserWallet = {
      userId,
      balance: 0,
      transactions: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    
    await setDoc(walletRef, newWallet);
    return true;
  } catch (error) {
    // Debug error removed
    return false;
  }
};

export const getUserWallet = async (userId: string): Promise<UserWallet | null> => {
  try {
    const firestore = getFirestore();
    const walletRef = doc(firestore, 'wallets', userId);
    const walletSnap = await getDoc(walletRef);
    
    if (walletSnap.exists()) {
      return walletSnap.data() as UserWallet;
    } else {
      // Create wallet if it doesn't exist
      await createUserWallet(userId);
      return await getUserWallet(userId);
    }
  } catch (error) {
    // Debug error removed
    return null;
  }
};

export const addWalletTransaction = async (
  userId: string, 
  transaction: Omit<WalletTransaction, 'id' | 'createdAt'>
): Promise<boolean> => {
  try {
    const firestore = getFirestore();
    const walletRef = doc(firestore, 'wallets', userId);
    const walletSnap = await getDoc(walletRef);
    
    if (!walletSnap.exists()) {
      await createUserWallet(userId);
    }
    
    const currentWallet = walletSnap.data() as UserWallet;
    const newTransaction: WalletTransaction = {
      ...transaction,
      id: `txn_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
      createdAt: new Date().toISOString()
    };
    
    // Calculate new balance
    let newBalance = currentWallet.balance;
    if (transaction.type === 'deposit' || transaction.type === 'gift_card_redemption') {
      newBalance += transaction.amount;
    } else if (transaction.type === 'withdrawal') {
      // withdrawal amount should be negative, so add it
      newBalance += transaction.amount;
    }
    
    const updatedWallet: UserWallet = {
      ...currentWallet,
      balance: Math.max(0, newBalance), // Ensure balance doesn't go negative
      transactions: [newTransaction, ...currentWallet.transactions],
      updatedAt: new Date().toISOString()
    };
    
    await setDoc(walletRef, updatedWallet);
    return true;
  } catch (error) {
    // Debug error removed
    return false;
  }
};

export const updateWalletBalance = async (userId: string, newBalance: number): Promise<boolean> => {
  try {
    const firestore = getFirestore();
    const walletRef = doc(firestore, 'wallets', userId);
    const walletSnap = await getDoc(walletRef);
    
    if (!walletSnap.exists()) {
      return false;
    }
    
    const currentWallet = walletSnap.data() as UserWallet;
    const updatedWallet: UserWallet = {
      ...currentWallet,
      balance: Math.max(0, newBalance),
      updatedAt: new Date().toISOString()
    };
    
    await setDoc(walletRef, updatedWallet);
    return true;
  } catch (error) {
    // Debug error removed
    return false;
  }
};

// Payment Information Database Functions
export const saveUserPaymentInfo = async (paymentInfo: UserPaymentInfo): Promise<boolean> => {
  try {
    const firestore = getFirestore();
    // Store in users collection instead of root paymentInfo collection
    const paymentRef = doc(firestore, 'users', paymentInfo.userId, 'paymentInfo', 'data');
    
    const dataToSave = {
      ...paymentInfo,
      updatedAt: new Date().toISOString()
    };
    
    await setDoc(paymentRef, dataToSave);
    return true;
  } catch (error) {
    // Debug error removed
    return false;
  }
};

export const getUserPaymentInfo = async (userId: string): Promise<UserPaymentInfo | null> => {
  try {
    const firestore = getFirestore();
    // Get from users collection instead of root paymentInfo collection
    const paymentRef = doc(firestore, 'users', userId, 'paymentInfo', 'data');
    const paymentSnap = await getDoc(paymentRef);
    
    if (paymentSnap.exists()) {
      return paymentSnap.data() as UserPaymentInfo;
    } else {
      // Create empty payment info if it doesn't exist
      const newPaymentInfo: UserPaymentInfo = {
        userId,
        savedPaymentMethods: [],
        billingAddress: {
          firstName: '',
          lastName: '',
          address: '',
          city: '',
          state: '',
          zipCode: '',
          country: 'US'
        },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      
      await saveUserPaymentInfo(newPaymentInfo);
      return newPaymentInfo;
    }
  } catch (error) {
    // Debug error removed
    return null;
  }
};

export const addSavedPaymentMethod = async (
  userId: string, 
  paymentMethod: Omit<SavedPaymentMethod, 'id' | 'createdAt'>
): Promise<boolean> => {
  try {
    const currentPaymentInfo = await getUserPaymentInfo(userId);
    if (!currentPaymentInfo) return false;
    
    const newPaymentMethod: SavedPaymentMethod = {
      ...paymentMethod,
      id: `pm_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
      createdAt: new Date().toISOString()
    };
    
    // If this is set as default, make others non-default
    if (paymentMethod.isDefault) {
      currentPaymentInfo.savedPaymentMethods = currentPaymentInfo.savedPaymentMethods.map(pm => ({
        ...pm,
        isDefault: false
      }));
    }
    
    const updatedPaymentInfo: UserPaymentInfo = {
      ...currentPaymentInfo,
      savedPaymentMethods: [newPaymentMethod, ...currentPaymentInfo.savedPaymentMethods],
      updatedAt: new Date().toISOString()
    };
    
    return await saveUserPaymentInfo(updatedPaymentInfo);
  } catch (error) {
    // Debug error removed
    return false;
  }
};

// Get incomplete bookings for a user (for booking recovery)
export async function getIncompleteBookingsForUser(userId: string): Promise<BookingData[]> {
  try {
    // Debug log removed
    const db = getDatabase();
    const bookingsRef = ref(db, 'bookings');
    const snapshot = await get(bookingsRef);
    
    if (!snapshot.exists()) {
      // Debug log removed
      return [];
    }
    
    const allBookings = snapshot.val();
    const incompleteBookings: BookingData[] = [];
    const userBookings = Object.keys(allBookings).filter(bookingId => allBookings[bookingId].customerID === userId);
    
    // Debug log removed
    
    // Find bookings for this user that are truly incomplete
    Object.keys(allBookings).forEach(bookingId => {
      const booking = allBookings[bookingId];
      
      // Only include bookings for this user
      if (booking.customerID !== userId) {
        return;
      }
      
      // Debug log removed
      
      // Exclude cancelled, completed, confirmed, or deferred bookings
      // Deferred bookings are managed separately through the profile page
      if (booking.status === 'cancelled' || booking.status === 'completed' || booking.status === 'confirmed' || booking.status === 'deferred') {
        // Debug log removed
        return;
      }
      
      // Check if payment is truly incomplete
      const paymentDetails = booking.paymentDetails;
      const hasCompletedPayment = paymentDetails?.paymentStatus === 'completed';
      
      if (hasCompletedPayment) {
        // If payment is completed, check if this is a deposit scenario requiring more action
        const paidAmount = (paymentDetails.depositAmount || 0);
        const totalAmount = paymentDetails.totalAmount || 0;
        const remainingBalance = paymentDetails.remainingBalance || 0;
        
        // If full payment is complete (paid amount equals total or no remaining balance)
        if (paidAmount >= totalAmount || remainingBalance <= 0) {
          // Full payment complete - this booking doesn't need continuation
          // Debug log removed
          return;
        }
        
        // Debug log removed
        // If it's a deposit payment with remaining balance, still include it
        // because user needs to complete the remaining payment
      }
      
      // Include bookings that are:
      // 1. Status is pending with no payment completed yet, OR
      // 2. Status is pending with only partial payment (deposit) completed
      // Note: Deferred bookings are excluded and managed separately through profile page
      if (booking.status === 'pending' &&
          (!hasCompletedPayment || (hasCompletedPayment && (paymentDetails.remainingBalance || 0) > 0))) {
        // Debug log removed
        incompleteBookings.push(booking);
      } else {
        // Debug log removed
      }
    });
    
    // Sort by creation date (most recent first)
    incompleteBookings.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    
    // Debug log removed
    return incompleteBookings;
  } catch (error) {
    // Debug error removed
    return [];
  }
}

// Check if booking should be deferred (event within 2 days)
export function shouldDeferBooking(eventDate: string): boolean {
  const event = new Date(eventDate);
  const now = new Date();
  const twoDaysFromNow = new Date(now.getTime() + (2 * 24 * 60 * 60 * 1000));
  
  return event <= twoDaysFromNow;
}

// Update booking to deferred status
export async function deferBooking(bookingId: string, reason?: string): Promise<boolean> {
  try {
    const booking = await loadBookingData(bookingId);
    if (!booking) {
      // Debug error removed
      return false;
    }
    
    booking.status = 'deferred';
    booking.updatedAt = new Date().toISOString();
    
    // Add a note about why it was deferred
    if (!booking.notes) {
      booking.notes = [];
    }
    
    booking.notes.push({
      type: 'system',
      message: reason || 'Booking deferred due to event date within 2 days of contract signing',
      timestamp: new Date().toISOString()
    });
    
    const success = await saveBookingData(booking);
    if (success) {
    }
    
    return success;
  } catch (error) {
    // Debug error removed
    return false;
  }
}

// Delete all user data (for account deletion)
export async function deleteAllUserData(userId: string): Promise<{
  success: boolean;
  deletedWalletBalance?: number;
  error?: string;
}> {
  try {
    const db = getDatabase();
    const firestore = getFirestore();
    
    // Get user wallet to check balance
    let walletBalance = 0;
    try {
      const userWallet = await getUserWallet(userId);
      if (userWallet) {
        walletBalance = userWallet.balance;
      }
    } catch (error) {
      // Debug warning removed
    }
    
    // Delete from Realtime Database
    
    // Delete user wallet data
    const walletRef = ref(db, `userWallets/${userId}`);
    await set(walletRef, null);
    
    // Delete user payment info
    const paymentInfoRef = ref(db, `userPaymentInfo/${userId}`);
    await set(paymentInfoRef, null);
    
    // Delete user bookings (mark as deleted to preserve order history)
    const bookingsRef = ref(db, 'bookings');
    const bookingsSnapshot = await get(bookingsRef);
    
    if (bookingsSnapshot.exists()) {
      const allBookings = bookingsSnapshot.val();
      const updates: Record<string, any> = {};
      
      Object.keys(allBookings).forEach(bookingId => {
        const booking = allBookings[bookingId];
        if (booking.customerID === userId) {
          updates[`bookings/${bookingId}/status`] = 'deleted';
          updates[`bookings/${bookingId}/customerInfo/deleted`] = true;
          updates[`bookings/${bookingId}/deletedAt`] = new Date().toISOString();
        }
      });
      
      if (Object.keys(updates).length > 0) {
        await update(ref(db), updates);
      }
    }
    
    // Delete gift cards purchased by user (but not promotional ones)
    const giftCardsRef = ref(db, 'giftCards');
    const giftCardsSnapshot = await get(giftCardsRef);
    
    if (giftCardsSnapshot.exists()) {
      const allGiftCards = giftCardsSnapshot.val();
      const giftCardUpdates: Record<string, any> = {};
      
      Object.keys(allGiftCards).forEach(giftCardCode => {
        const giftCard = allGiftCards[giftCardCode];
        if (giftCard.purchaserUserId === userId && !giftCard.isGift) {
          // Mark as deleted instead of removing completely
          giftCardUpdates[`giftCards/${giftCardCode}/status`] = 'deleted';
          giftCardUpdates[`giftCards/${giftCardCode}/deletedAt`] = new Date().toISOString();
        }
      });
      
      if (Object.keys(giftCardUpdates).length > 0) {
        await update(ref(db), giftCardUpdates);
      }
    }
    
    // Delete from Firestore collections
    
    try {
      // Delete from paymentInfo collection
      const { collection, query, where, getDocs, deleteDoc } = await import('firebase/firestore');
      
      const paymentInfoQuery = query(
        collection(firestore, 'paymentInfo'), 
        where('userId', '==', userId)
      );
      const paymentInfoSnapshot = await getDocs(paymentInfoQuery);
      
      const paymentInfoDeletions = paymentInfoSnapshot.docs.map(doc => deleteDoc(doc.ref));
      await Promise.all(paymentInfoDeletions);
      
      // Delete from wallets collection
      const walletsQuery = query(
        collection(firestore, 'wallets'), 
        where('userId', '==', userId)
      );
      const walletsSnapshot = await getDocs(walletsQuery);
      
      const walletsDeletions = walletsSnapshot.docs.map(doc => deleteDoc(doc.ref));
      await Promise.all(walletsDeletions);
      
    } catch (firestoreError) {
      // Debug error removed
      // Continue with deletion even if Firestore deletion partially fails
    }

    return {
      success: true,
      deletedWalletBalance: walletBalance
    };
    
  } catch (error) {
    // Debug error removed
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error'
    };
  }
}

// Membership interfaces
export interface UserMembership {
  jumpClub: boolean;
  dateStarted?: string; // ISO date when membership started
  cancelled?: boolean; // If true, cancel at next billing cycle
  createdAt?: string;
  updatedAt?: string;
}

export interface MembershipPayment {
  id: string;
  userId: string;
  membershipType: 'jump-club';
  amount: number;
  paymentDate: string;
  nextBillingDate: string;
  paymentMethodId?: string;
  paypalTransactionId?: string;
  status: 'pending' | 'completed' | 'failed' | 'cancelled';
  failureReason?: string;
  createdAt: string;
}

// Membership utility functions - Updated to use activeSubscriptions collection
export const getUserMembership = async (userId: string): Promise<UserMembership | null> => {
  try {
    const firestore = getFirestore();
    
    // Query the user's activeSubscriptions collection for active subscriptions (fast query)
    const activeSubscriptionsRef = collection(firestore, 'users', userId, 'activeSubscriptions');
    const activeSubscriptionsQuery = query(
      activeSubscriptionsRef, 
      where('status', 'in', ['Active', 'ACTIVE', 'Pending', 'Suspended'])
    );
    
    const subscriptionsSnapshot = await getDocs(activeSubscriptionsQuery);
    
    // If we have active subscriptions, user is a member
    if (!subscriptionsSnapshot.empty) {
      const subscriptionDoc = subscriptionsSnapshot.docs[0];
      const subscriptionData = subscriptionDoc.data();
      
      return {
        jumpClub: true,
        dateStarted: subscriptionData.createdAt ? 
          (subscriptionData.createdAt.seconds ? 
            new Date(subscriptionData.createdAt.seconds * 1000).toISOString() : 
            subscriptionData.createdAt) : 
          undefined,
        cancelled: subscriptionData.status === 'Cancelled',
        createdAt: subscriptionData.createdAt,
        updatedAt: subscriptionData.lastUpdated || subscriptionData.updatedAt
      };
    }
    
    return null;
  } catch (error) {
    // Debug error removed
    return null;
  }
};

export const updateUserMembership = async (
  userId: string, 
  membershipType: 'jump-club', 
  isActive: boolean
): Promise<boolean> => {
  try {
    // Debug log removed
    // Debug log removed
    
    // This function is now deprecated as membership status is determined by active subscriptions
    // The actual membership status should be managed through the subscription lifecycle
    return true;
  } catch (error) {
    // Debug error removed
    return false;
  }
};

export const isUserMember = async (userId: string, membershipType?: 'jump-club'): Promise<boolean> => {
  try {
    const firestore = getFirestore();
    
    // Query the user's activeSubscriptions collection for active subscriptions (fast query)
    const activeSubscriptionsRef = collection(firestore, 'users', userId, 'activeSubscriptions');
    const activeSubscriptionsQuery = query(
      activeSubscriptionsRef, 
      where('status', 'in', ['Active', 'ACTIVE', 'Pending', 'Suspended'])
    );
    
    const subscriptionsSnapshot = await getDocs(activeSubscriptionsQuery);
    
    // If we have any active subscriptions, user is a member
    return !subscriptionsSnapshot.empty;
  } catch (error) {
    // Debug error removed
    return false;
  }
};

// Helper function to apply membership discount to cart total
export const applyMembershipDiscount = (
  cartTotal: number, 
  hasMembership: boolean, 
  excludeGiftCardsAndMemberships: boolean = true
): number => {
  if (!hasMembership) {
    return cartTotal;
  }
  
  // Apply 25% discount
  return cartTotal * 0.75;
};

// Membership Payment Functions
export const saveMembershipPayment = async (payment: MembershipPayment): Promise<boolean> => {
  try {
    const firestore = getFirestore();
    const paymentRef = doc(firestore, 'membershipPayments', payment.id);
    
    await setDoc(paymentRef, {
      ...payment,
      createdAt: new Date().toISOString()
    });
    
    return true;
  } catch (error) {
    // Debug error removed
    return false;
  }
};

export const getUsersMembershipPayments = async (userId: string): Promise<MembershipPayment[]> => {
  try {
    const firestore = getFirestore();
    const paymentsRef = collection(firestore, 'membershipPayments');
    const q = query(
      paymentsRef, 
      where('userId', '==', userId), 
      orderBy('paymentDate', 'desc')
    );
    
    const snapshot = await getDocs(q);
    return snapshot.docs.map(doc => doc.data() as MembershipPayment);
  } catch (error) {
    // Debug error removed
    return [];
  }
};

export const updateMembershipDateStarted = async (userId: string, membershipType: 'jump-club'): Promise<boolean> => {
  try {
    // Debug log removed
    // Debug log removed
    
    // This function is deprecated as membership dates are managed through subscription lifecycle
    return true;
  } catch (error) {
    // Debug error removed
    return false;
  }
};

export const cancelMembership = async (userId: string): Promise<boolean> => {
  try {
    // Debug log removed
    // Debug log removed
    
    // This function is deprecated as membership cancellation is managed through PayPal subscription cancellation
    return true;
  } catch (error) {
    // Debug error removed
    return false;
  }
};

/**
 * Delete pending and deferred bookings that have overlapping items with the completed booking
 * This cleans up abandoned bookings when a user completes a new payment
 * @param userId - The user's ID
 * @param completedBookingId - The ID of the booking that was just completed (to exclude it)
 * @param completedBookingItems - Array of item names from the completed booking
 * @returns Number of bookings deleted
 */
export async function deletePendingBookingsWithOverlappingItems(
  userId: string,
  completedBookingId: string,
  completedBookingItems: string[]
): Promise<number> {
  try {
    console.log('🗑️ [CLEANUP] Checking for pending/deferred bookings to delete...', {
      userId,
      completedBookingId,
      itemCount: completedBookingItems.length
    });

    const db = getDatabase();
    const bookingsRef = ref(db, 'bookings');
    const snapshot = await get(bookingsRef);

    if (!snapshot.exists()) {
      console.log('🗑️ [CLEANUP] No bookings found in database');
      return 0;
    }

    const allBookings = snapshot.val();
    let deletedCount = 0;

    // Find all pending and deferred bookings for this user
    for (const bookingId of Object.keys(allBookings)) {
      const booking = allBookings[bookingId];

      // Skip if not this user's booking
      if (booking.customerID !== userId) {
        continue;
      }

      // Skip the booking that was just completed
      if (bookingId === completedBookingId) {
        continue;
      }

      // Only target pending and deferred bookings
      if (booking.status !== 'pending' && booking.status !== 'deferred') {
        continue;
      }

      // Check if this booking has any overlapping items
      const bookingItems = booking.orderDetails?.items || [];
      const bookingItemNames = bookingItems.map((item: any) => item.name);

      const hasOverlap = bookingItemNames.some((itemName: string) =>
        completedBookingItems.includes(itemName)
      );

      if (hasOverlap) {
        console.log(`🗑️ [CLEANUP] Deleting ${booking.status} booking ${bookingId} with overlapping items:`, {
          overlappingItems: bookingItemNames.filter((name: string) => completedBookingItems.includes(name))
        });

        // Delete the booking from database
        const bookingToDeleteRef = ref(db, `bookings/${bookingId}`);
        await remove(bookingToDeleteRef);
        deletedCount++;

        console.log(`✅ [CLEANUP] Deleted booking ${bookingId}`);
      }
    }

    console.log(`🗑️ [CLEANUP] Cleanup complete. Deleted ${deletedCount} booking(s)`);
    return deletedCount;
  } catch (error) {
    console.error('❌ [CLEANUP] Error deleting pending bookings:', error);
    return 0;
  }
}

/**
 * Get a Firestore document
 * @param path - Document path (e.g., 'users/userId/paymentInfo/data')
 * @returns Document data or null if not found
 */
export const getDocument = async (path: string): Promise<any | null> => {
  try {
    const { initFirebase } = await import('./firebase');
    const app = initFirebase();
    const db = getFirestore(app);
    const docRef = doc(db, path);
    const docSnap = await getDoc(docRef);
    
    if (docSnap.exists()) {
      return docSnap.data();
    }
    return null;
  } catch (error) {
    console.error(`Error getting document ${path}:`, error);
    return null;
  }
};

/**
 * Update a Firestore document (merges with existing data)
 * @param path - Document path (e.g., 'users/userId/paymentInfo/data')
 * @param data - Data to update
 * @returns Success status
 */
export const updateDocument = async (path: string, data: any): Promise<boolean> => {
  try {
    const { initFirebase } = await import('./firebase');
    const app = initFirebase();
    const db = getFirestore(app);
    const docRef = doc(db, path);
    
    await setDoc(docRef, data, { merge: true });
    return true;
  } catch (error) {
    console.error(`Error updating document ${path}:`, error);
    return false;
  }
};
