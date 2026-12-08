"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { Loader2, Lock, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useRole, type RoleId } from "@/lib/role-context";
import { useTranslation } from "@/lib/i18n/context";
import { migrateLegacyN3ClassData } from "@/lib/db/seed";

function isRouteAllowed(pathname: string, role: RoleId): boolean {
  // Admin-only routes
  if (pathname.startsWith("/portal/users") || pathname.startsWith("/portal/leads")) {
    return role === "admin";
  }

  // Sensei & Admin authoring routes
  if (pathname.startsWith("/portal/tests/create") || pathname.startsWith("/portal/tests/manage")) {
    return role === "sensei" || role === "admin";
  }

  // Guest can only view Overview (/portal) and Profile (/portal/profile)
  if (role === "guest") {
    return pathname === "/portal" || pathname.startsWith("/portal/profile");
  }

  return true;
}

/**
 * Outer guard: ensures the visitor is authenticated via Firebase Auth.
 * Prevents unauthenticated users from seeing the LMS Portal shell.
 */
export function PortalAuthGuard({ children }: { children: ReactNode }) {
  const router = useRouter();
  const { firebaseUser, isLoadingAuth, role } = useRole();
  const { lang } = useTranslation();

  useEffect(() => {
    if (!isLoadingAuth && !firebaseUser) {
      router.replace("/login");
    }
  }, [isLoadingAuth, firebaseUser, router]);

  // One-time silent Admin migration: relink legacy cls-n3-246 records to cls-n3-01
  useEffect(() => {
    if (isLoadingAuth || !firebaseUser || role !== "admin") return;
    if (typeof window === "undefined") return;
    const key = "shinme_migrated_n3_246_to_01_v2";
    if (window.localStorage.getItem(key)) return;
    window.localStorage.setItem(key, "1");
    migrateLegacyN3ClassData().catch((err) => {
      console.warn("[PortalAuthGuard] Legacy N3 migration skipped:", err);
      window.localStorage.removeItem(key);
    });
  }, [isLoadingAuth, firebaseUser, role]);

  if (isLoadingAuth) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-shinme-bg p-6">
        <div className="flex flex-col items-center gap-3 text-center">
          <Loader2 className="size-8 animate-spin text-shinme-primary" />
          <p className="text-sm font-bold text-shinme-muted">
            {lang === "vi"
              ? "Đang xác thực phiên làm việc Shinme..."
              : lang === "ja"
                ? "Shinmeセッションを認証中..."
                : "Authenticating Shinme session..."}
          </p>
        </div>
      </div>
    );
  }

  if (!firebaseUser) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-shinme-bg p-6">
        <div className="flex flex-col items-center gap-4 text-center max-w-sm">
          <div className="grid size-14 place-items-center rounded-2xl bg-shinme-leaf text-shinme-primary">
            <Lock className="size-7" />
          </div>
          <h2 className="text-lg font-black text-shinme-ink">
            {lang === "vi" ? "Yêu cầu đăng nhập" : lang === "ja" ? "ログインが必要です" : "Login Required"}
          </h2>
          <p className="text-xs font-medium text-shinme-muted">
            {lang === "vi"
              ? "Bạn cần đăng nhập để truy cập Cổng học tập trực tuyến Shinme. Đang chuyển hướng..."
              : lang === "ja"
                ? "Shinme学習ポータルへアクセスするにはログインが必要です。リダイレクト中..."
                : "You must be logged in to access the Shinme Learning Portal. Redirecting..."}
          </p>
          <Button asChild size="sm">
            <Link href="/login">
              {lang === "vi" ? "Đi tới trang Đăng nhập" : lang === "ja" ? "ログインページへ" : "Go to Login"}
            </Link>
          </Button>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}

/**
 * Inner route guard: verifies the authenticated user's role is permitted on this route.
 * Keeps the Sidebar visible so the user can easily navigate back.
 */
export function PortalRouteGuard({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { role } = useRole();
  const { lang } = useTranslation();

  if (!isRouteAllowed(pathname, role)) {
    return (
      <div className="flex min-h-[70vh] items-center justify-center p-6">
        <div className="max-w-md rounded-3xl border border-shinme-border bg-shinme-surface p-8 text-center shadow-[var(--shadow-card)] space-y-4">
          <div className="mx-auto grid size-14 place-items-center rounded-2xl bg-shinme-warn-soft text-[#8a5a12]">
            <ShieldAlert className="size-7" />
          </div>
          <h2 className="text-xl font-black text-shinme-ink">
            {lang === "vi" ? "Không có quyền truy cập" : lang === "ja" ? "アクセス権限がありません" : "Access Denied"}
          </h2>
          <p className="text-xs font-medium leading-relaxed text-shinme-muted">
            {role === "guest"
              ? (lang === "vi"
                  ? "Tài khoản Khách (chưa xếp lớp) chỉ có thể xem Tổng quan và Hồ sơ cá nhân. Vui lòng đợi Admin xếp lớp học cho bạn."
                  : lang === "ja"
                    ? "ゲストアカウントはダッシュボードとプロフィールのみ閲覧可能です。管理者がクラスを配属するまでお待ちください。"
                    : "Guest accounts can only view Overview and Profile. Please wait for an Admin to place you into a class.")
              : (lang === "vi"
                  ? "Tài khoản của bạn không có quyền mở trang chức năng này."
                  : lang === "ja"
                    ? "このページを表示する権限がありません。"
                    : "Your account does not have permission to view this page.")}
          </p>
          <div className="pt-2">
            <Button asChild size="sm">
              <Link href="/portal">
                {lang === "vi" ? "Quay về Tổng quan Portal" : lang === "ja" ? "ダッシュボードへ戻る" : "Back to Portal Overview"}
              </Link>
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}
