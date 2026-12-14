import { supabase } from "./supabase";

export interface PaymentInput {
  orderId?: string;
  checkoutGroupId?: string;
  amountPaise?: number;
  orderNumber?: string;
}

export interface PaymentResult {
  razorpay_payment_id?: string;
  razorpay_order_id?: string;
  razorpay_signature?: string;
}

function loadRazorpay(): Promise<void> {
  if (typeof window !== "undefined" && (window as any).Razorpay) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const existing = document.querySelector('script[src="https://checkout.razorpay.com/v1/checkout.js"]');
    if (existing) {
      resolve();
      return;
    }
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("Could not load secure payment checkout."));
    document.body.appendChild(script);
  });
}

export async function payWithRazorpay(
  input: PaymentInput,
  prefill?: { name?: string; email?: string; contact?: string },
): Promise<PaymentResult> {
  const { data: created, error: createError } = await supabase.functions.invoke(
    "razorpay-create-order",
    { body: input },
  );
  if (
    createError ||
    !created?.keyId ||
    !created?.razorpayOrderId ||
    !Number.isSafeInteger(created?.amountPaise) ||
    created.amountPaise <= 0
  ) {
    throw new Error(
      createError?.message || created?.error || "Could not initialize secure payment order.",
    );
  }

  const keyId: string = created.keyId;
  const amountPaise: number = created.amountPaise;
  const orderNumber: string = created.orderNumber || input.orderNumber || "LELAM";

  await loadRazorpay();

  return new Promise<PaymentResult>((resolve, reject) => {
    const RazorpayConstructor = (window as any).Razorpay;
    if (!RazorpayConstructor) {
      reject(new Error("Razorpay SDK could not be loaded."));
      return;
    }

    const options: any = {
      key: keyId,
      amount: amountPaise,
      currency: "INR",
      name: "lelam.co",
      description: `Order ${orderNumber}`,
      prefill: {
        name: prefill?.name || "",
        email: prefill?.email || "",
        contact: prefill?.contact || "",
      },
      theme: { color: "#493022" },
      config: {
        display: {
          blocks: {
            banks: {
              name: "Pay via UPI, Card, or Netbanking",
              instruments: [
                { method: "upi" },
                { method: "card" },
                { method: "netbanking" },
              ],
            },
          },
          sequence: ["block.banks"],
          preferences: {
            show_default_blocks: false,
          },
        },
      },
      method: {
        netbanking: true,
        card: true,
        upi: true,
        wallet: false,
        emi: false,
        paylater: false,
      },
      handler: async (response: Record<string, string>) => {
        try {
          const { data: verifyData, error: verifyError } = await supabase.functions.invoke(
            "razorpay-verify-payment",
            { body: { ...input, ...response } },
          );
          if (verifyError || !verifyData?.ok) {
            reject(
              new Error(
                verifyError?.message || verifyData?.error || "Payment verification failed.",
              ),
            );
            return;
          }
          resolve(response as PaymentResult);
        } catch (err: any) {
          reject(new Error(err?.message || "Could not verify payment with server."));
        }
      },
      modal: {
        ondismiss: () => {
          reject(new Error("Payment was cancelled."));
        },
      },
    };

    options.order_id = created.razorpayOrderId;

    const checkout = new RazorpayConstructor(options);
    checkout.on("payment.failed", (event: any) => {
      reject(new Error(event?.error?.description || "Payment failed. Please try again."));
    });
    checkout.open();
  });
}
