'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Plus,
  FileText,
  Clock,
  CheckCircle,
  AlertCircle,
  ArrowRight,
} from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { claimsApi, Claim, claimNumber } from '@/lib/claims-api';
import { newClaimPath, signInPath } from '@/lib/claim-entry';
import { claimStatusLabel } from '@/lib/claim-status';
import { OTHER_SITE_COPY, type OtherSite } from '@/lib/other-site';
import { FriendCodeForm } from '@/components/claims/FriendCodeForm';
import { ClaimsFrame } from '@/components/claims/ClaimsFrame';

export default function ClaimsPage() {
  const router = useRouter();
  const { user, isLoading: authLoading } = useAuth();
  const [claims, setClaims] = useState<Claim[]>([]);
  const [otherSite, setOtherSite] = useState<OtherSite | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!authLoading && !user) {
      router.push(signInPath('/claims', window.location.search));
      return;
    }

    if (user) {
      loadClaims();
    }
  }, [user, authLoading, router]);

  const loadClaims = async () => {
    try {
      setLoading(true);
      const data = await claimsApi.getClaimList();
      setClaims(data.claims);
      setOtherSite(data.otherSite);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load claims');
    } finally {
      setLoading(false);
    }
  };

  const handleCreateClaim = () => {
    // Navigate to intro screens first
    router.push(newClaimPath(window.location.search));
  };

  const getStatusIcon = (status: Claim['status']) => {
    switch (status) {
      case 'submitted':
        return <CheckCircle className="w-5 h-5 text-green-500" />;
      case 'processing':
        return <Clock className="w-5 h-5 text-blue-500" />;
      case 'completed':
        return <CheckCircle className="w-5 h-5 text-green-600" />;
      default:
        return <FileText className="w-5 h-5 text-gray-400" />;
    }
  };

  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  };

  if (authLoading || loading) {
    return (
      <div className="claims-page-loading">
        <div className="claims-spinner" />
        <span>Loading...</span>
      </div>
    );
  }

  return (
    <ClaimsFrame title="My claims" wide>
      <div className="claims-list-page">
        <div className="claims-list-header">
          <div>
            <h1 className="claims-list-title">My Claims</h1>
            <p className="claims-list-subtitle">
              Manage your German pension refund claims
            </p>
          </div>
          <button
            onClick={handleCreateClaim}
            className="claims-btn claims-btn-primary"
            disabled={loading}
          >
            <Plus className="w-4 h-4" />
            <span>New Claim</span>
          </button>
        </div>

        {error && (
          <div className="claims-error-banner">
            <AlertCircle className="w-5 h-5" />
            <span>{error}</span>
          </div>
        )}

        {otherSite && (
          <p className="claims-list-subtitle claims-other-site">
            {OTHER_SITE_COPY.text(otherSite.name)}{' '}
            <a href={otherSite.url}>{OTHER_SITE_COPY.link(otherSite.name)}</a>
          </p>
        )}

        {error ? null : (
          <FriendCodeForm
            mayAdd={claims.every((claim) => claim.status === 'draft')}
          />
        )}

        {claims.length === 0 ? (
          <div className="claims-empty-state">
            <FileText className="w-16 h-16 text-gray-300" />
            <h2>No claims yet</h2>
            <p>Start your German pension refund claim to get started.</p>
            <button
              onClick={handleCreateClaim}
              className="claims-btn claims-btn-primary"
              disabled={loading}
            >
              <Plus className="w-4 h-4" />
              <span>Start New Claim</span>
            </button>
          </div>
        ) : (
          <div className="claims-list">
            {claims.map((claim) => (
              <div
                key={claim.id}
                className="claims-list-item"
                onClick={() => router.push(`/claims/${claim.id}`)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    router.push(`/claims/${claim.id}`);
                  }
                }}
              >
                <div className="claims-list-item-icon">
                  {getStatusIcon(claim.status)}
                </div>
                <div className="claims-list-item-content">
                  <div className="claims-list-item-header">
                    <span className="claims-list-item-type">
                      {claim.claimType === 'own_refund'
                        ? 'Own Pension Refund'
                        : 'Surviving Spouse Claim'}
                    </span>
                    <span
                      className={`claims-list-item-status status-${claim.status}`}
                    >
                      {claimStatusLabel(claim)}
                    </span>
                  </div>
                  <div className="claims-list-item-meta">
                    <span>Claim number {claimNumber(claim.id)}</span>
                    <span> &middot; Created {formatDate(claim.createdAt)}</span>
                    {claim.updatedAt !== claim.createdAt && (
                      <span>
                        {' '}
                        &middot; Updated {formatDate(claim.updatedAt)}
                      </span>
                    )}
                  </div>
                </div>
                <ArrowRight className="claims-list-item-arrow" />
              </div>
            ))}
          </div>
        )}
      </div>
    </ClaimsFrame>
  );
}
